import { z } from "zod"
import { createHash } from "node:crypto"
import {
  GB,
  charging,
  type Entry,
  type Kind,
  type LibrarySummary,
  type LibraryTitle,
  type Media,
  type Profile,
  type Volume,
} from "../lib/model"
import type { Room } from "./store"
import type { Config } from "./config"
import { demand, offline } from "./errors"

const amount = z.number().int().nonnegative()
const positive = amount.positive()
const part = z.object({
  number: amount,
  episodes: positive,
  bytes: amount,
  files: amount,
  added: amount.optional(),
  key: positive.optional(),
})
const title = z.object({
  key: positive,
  tmdbId: positive.optional(),
  tvdbId: positive.optional(),
  kind: z.enum(["movie", "tv"]),
  title: z.string().min(1).max(210),
  added: amount,
  year: amount,
  synopsis: z.string().max(2500),
  bytes: amount,
  files: amount,
  seasons: z.array(part),
  linked: z.boolean().optional(),
})
const snapshot = z.object({
  version: z.literal(1),
  total: positive,
  free: amount,
  allocated: amount,
  files: amount,
  missing: amount,
  items: z.array(title),
  fragments: amount.default(0),
  unmatchedTV: amount.default(0),
  extras: z
    .array(
      z.object({
        match: z.string().regex(/^[0-9a-f]{64}$/),
        format: z.string().regex(/^[A-Z0-9]{2,5}$/),
        bytes: positive,
        allocated: amount,
      }),
    )
    .default([]),
})
export type Snapshot = z.infer<typeof snapshot>
export type Index = {
  items: LibraryTitle[]
  summary: LibrarySummary
  volume: Volume
  managers: Record<Kind, Manager>
}
export type Managed = {
  id: number
  tmdbId?: number | null
  tvdbId?: number | null
  qualityProfileId: number
  rootFolderPath?: string | null
  title?: string | null
  year?: number | null
  added?: string | null
  overview?: string | null
  monitored?: boolean
  hasFile?: boolean
  sizeOnDisk?: number
  movieFile?: { path?: string | null; size?: number; dateAdded?: string | null } | null
  images?: { coverType: string; remoteUrl?: string | null }[] | null
  seasons?:
    | {
        seasonNumber: number
        monitored?: boolean
        allUnmonitored?: boolean
        statistics?: {
          totalEpisodeCount?: number
          episodeCount?: number
          episodeFileCount?: number
          sizeOnDisk?: number
        } | null
      }[]
    | null
}
export type QueueItem = {
  id?: number
  bytes: number
  downloadId?: string
  season?: number
  tmdbId?: number
  tvdbId?: number
  total?: number
  status?: string
  tracked?: string
  health?: string
  eta?: number
}
export type Manager = { items: Managed[]; queue: QueueItem[] }
const mediaKey = (t: Snapshot["items"][number]) => (t.tmdbId ? t.kind + "-" + t.tmdbId : "plex-" + t.key)

export async function readSnapshot(origin: string, request: typeof fetch) {
  let data
  try {
    const response = await request(origin + "/v1/inventory", {
      method: "GET",
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(12000),
      headers: { Accept: "application/json" },
    })
    if (!response.ok) throw Error()
    data = snapshot.parse(await response.json())
  } catch {
    throw offline("The Plex inventory reader")
  }
  const valid =
    data.total >= data.free + data.allocated &&
    new Set(data.items.map(mediaKey)).size === data.items.length &&
    data.files === data.items.reduce((sum, i) => sum + i.files, 0) &&
    data.items.every(
      (i) =>
        (i.linked || (i.bytes && i.files)) &&
        (i.kind === "movie"
          ? !i.seasons.length
          : i.seasons.length > 0 &&
            new Set(i.seasons.map((s) => s.number)).size === i.seasons.length &&
            i.seasons.reduce((sum, s) => sum + s.bytes, 0) === i.bytes &&
            i.seasons.reduce((sum, s) => sum + s.files, 0) === i.files),
    )
  demand(
    valid,
    "The Plex volume reported inconsistent sizes. Check the mount before syncing.",
    503,
    "inventory",
  )
  return data
}
export function contains(raw: Snapshot, media: Media, numbers: number[]) {
  return raw.items.some(
    (t) =>
      (mediaKey(t) === media.id ||
        (media.kind === "tv" && t.kind === "tv" && media.tvdbId && t.tvdbId === media.tvdbId)) &&
      (media.kind === "movie" || t.seasons.some((s) => numbers.includes(s.number))),
  )
}
export function plexLink(server: string | undefined, key: number | string) {
  if (server && /^[A-Za-z0-9_-]+$/.test(server) && /^\d+$/.test(String(key)))
    return "https://app.plex.tv/desktop/#!/server/" + server + "/details?key=%2Flibrary%2Fmetadata%2F" + key
}
export function poster(row?: Managed) {
  const source = row?.images?.find((i) => i.coverType === "poster")?.remoteUrl
  const file = source?.match(
    /^https:\/\/image\.tmdb\.org\/t\/p\/(?:original|w\d+)\/([\w-]+\.(?:jpg|png|webp))$/i,
  )
  if (file) return "https://image.tmdb.org/t/p/w500/" + file[1]
}
function artwork(row: Managed | undefined, previous?: Media) {
  const fresh = poster(row)
  // A scan can reuse the same poster for months. Carry the timestamp with
  // the URL, even when copying it to a season or an archived holding.
  if (fresh && fresh !== previous?.poster) return { poster: fresh, artworkFetchedAt: Date.now() }
  return { poster: previous?.poster, artworkFetchedAt: previous?.artworkFetchedAt }
}
function externalQueue(managers: Record<Kind, Manager>, entries: Entry[]) {
  const pending = new Map<string, number>()
  for (const kind of ["movie", "tv"] as const) {
    const manager = managers[kind]
    for (const [i, task] of manager.queue.entries()) {
      const row = manager.items.find((r) => r.id === task.id)
      // In-app reservations are already counted, including partially imported seasons.
      if (
        row &&
        entries.some(
          (e) =>
            (charging(e.status) || e.status === "shared") &&
            e.media.kind === kind &&
            (e.media.id === kind + "-" + row.tmdbId ||
              (kind === "tv" && e.media.tvdbId && e.media.tvdbId === row.tvdbId)) &&
            (kind === "movie" || (task.season !== undefined && e.seasons.includes(task.season))) &&
            !["ready", "removal"].includes(e.status) &&
            (e.status !== "shared" || e.sharedPending),
        )
      )
        continue
      const key = task.downloadId || kind + "-" + i
      pending.set(key, Math.max(pending.get(key) || 0, task.bytes))
    }
  }
  return Array.from(pending.values()).reduce((n, v) => n + v, 0)
}

export function buildIndex(
  raw: Snapshot,
  managers: Record<Kind, Manager>,
  profiles: Profile[],
  server: string | undefined,
  previous: LibraryTitle[],
  entries: Entry[],
): Index {
  const prior = new Map(previous.map((t) => [t.media.id, t]))
  const summary: LibrarySummary = {
    movies: 0,
    shows: 0,
    seasons: 0,
    episodes: 0,
    files: raw.files,
    movieBytes: 0,
    tvBytes: 0,
    bytes: 0,
    diskOnly: 0,
    updated: Date.now(),
  }
  const items = raw.items.map((item): LibraryTitle => {
    const { kind, bytes, files, added } = item
    const id = mediaKey(item)
    const manager = managers[kind].items.find((r) =>
      kind === "tv" && item.tvdbId ? r.tvdbId === item.tvdbId : item.tmdbId && r.tmdbId === item.tmdbId,
    )
    const seasons = item.seasons.map(({ key, ...s }) => {
      const stats = manager?.seasons?.find((r) => r.seasonNumber === s.number)?.statistics
      return {
        ...s,
        plexUrl: key ? plexLink(server, key) : undefined,
        total: stats?.totalEpisodeCount || stats?.episodeCount || undefined,
      }
    })
    const released = manager?.seasons?.filter(
      (s) => s.seasonNumber > 0 && (s.statistics?.episodeCount ?? s.statistics?.totalEpisodeCount),
    )
    const partial =
      seasons.some((s) => s.total && s.episodes < s.total) ||
      released?.some((r) => !seasons.some((s) => r.seasonNumber === s.number))
    const profileId = manager?.qualityProfileId
    const profileName = profiles.find((p) => p.id === profileId && p.kind === kind)?.name
    const media: Media = {
      id,
      kind,
      title: item.title,
      year: item.year,
      synopsis: item.synopsis,
      genres: [],
      tvdbId: item.tvdbId,
      ...artwork(manager, prior.get(id)?.media),
      external: kind === "tv" && partial ? "partial" : "available",
      plexUrl: plexLink(server, item.key),
      seriesProfile: kind === "tv" ? profileId : undefined,
      seasons:
        kind === "tv"
          ? seasons.map((s) => ({
              number: s.number,
              episodes: s.total || s.episodes,
              external: s.total && s.episodes < s.total ? "partial" : "available",
            }))
          : undefined,
    }
    if (kind === "movie") {
      summary.movies++
      summary.movieBytes += bytes
    } else {
      summary.shows++
      summary.tvBytes += bytes
      summary.seasons += seasons.length
      summary.episodes += seasons.reduce((v, s) => v + s.episodes, 0)
    }
    summary.bytes += bytes
    const imported =
      files === 1 && manager?.movieFile?.size === bytes
        ? Date.parse(manager.movieFile.dateAdded || "") || undefined
        : undefined
    return { media, bytes, files, added, imported, seasons, profileId, profileName, linked: item.linked }
  })
  const { total, free, missing, fragments } = raw
  let allocated = raw.allocated,
    unmatched = raw.unmatchedTV
  const possible = new Map(
    managers.movie.items
      .filter((r) => r.movieFile?.path)
      .map((r) => [createHash("sha256").update(r.movieFile!.path!).digest("hex"), r]),
  )
  const existing = new Set(items.map((i) => i.media.id))
  for (const extra of raw.extras) {
    const row = possible.get(extra.match)
    const id = "movie-" + row?.tmdbId
    if (!row?.tmdbId || !row.title || row.movieFile?.size !== extra.bytes || existing.has(id)) {
      unmatched += extra.allocated
      continue
    }
    existing.add(id)
    const media: Media = {
      id,
      kind: "movie",
      title: row.title.slice(0, 210),
      year: row.year || 0,
      synopsis: (row.overview || "").slice(0, 2500),
      genres: [],
      ...artwork(row, prior.get(id)?.media),
      diskFormat: extra.format,
      external: "available",
    }
    const profileId = row.qualityProfileId
    items.push({
      media,
      added: Date.parse(row.added || "") || 0,
      imported: Date.parse(row.movieFile.dateAdded || "") || undefined,
      bytes: extra.bytes,
      files: 1,
      seasons: [],
      profileId,
      profileName: profiles.find((p) => p.id === profileId && p.kind === "movie")?.name,
    })
    summary.movies++
    summary.diskOnly++
    summary.movieBytes += extra.bytes
    summary.bytes += extra.bytes
    summary.files++
    allocated += extra.allocated
  }
  const externalPending = externalQueue(managers, entries)
  return {
    items,
    summary,
    volume: { total, free, allocated, missing, externalPending, fragments, unmatched },
    managers,
  }
}

export function selectedBytes(item: LibraryTitle | undefined, seasons: number[]) {
  if (!item) return 0
  if (item.media.kind === "movie") return item.bytes
  return item.seasons.filter((s) => seasons.includes(s.number)).reduce((sum, s) => sum + s.bytes, 0)
}
// Credit only stored bytes actually observed on this disk. Active claims are
// unique by movie or season. Neither the old library nor pending reservations
// can inflate the extra headroom available for allocation.
export function poolInfo(config: Config, room: Room, entries: Entry[], items: LibraryTitle[]) {
  if (!config.inventoryUrl || !room.volume) return { capacity: room.capacity, volume: undefined }
  const byId = new Map(items.map((t) => [t.media.id, t]))
  const credited = entries.reduce(
    (n, e) =>
      n +
      ((charging(e.status) || e.status === "shared") && e.actual
        ? Math.min(e.actual, selectedBytes(byId.get(e.media.id), e.seasons))
        : 0),
    0,
  )
  const free = Math.min(room.volume.free, room.volumes?.movie ?? Infinity, room.volumes?.tv ?? Infinity)
  const ceiling = Math.max(0, credited + free - config.safetyGB * GB - room.volume.externalPending)
  const automatic = room.automatic ?? !!config.autoStorage
  return {
    capacity: automatic ? ceiling : Math.min(ceiling, room.capacity),
    volume: { ...room.volume, free, automatic, ceiling, credited, limit: room.capacity },
  }
}

export function mergeAvailability(media: Media, item?: LibraryTitle): Media {
  if (!item) return media
  const local = item.media
  const merged = { ...media, poster: media.poster || local.poster, plexUrl: local.plexUrl || media.plexUrl }
  if (media.kind === "movie") return { ...merged, external: "available" }
  const seasons = media.seasons?.map((s) => {
    const match = local.seasons?.find((i) => i.number === s.number)
    return match ? { ...s, external: match.external } : s
  })
  const all = seasons?.length && seasons.every((s) => s.external === "available")
  return {
    ...merged,
    seasons,
    external: all ? "available" : "partial",
    seriesProfile: media.seriesProfile || local.seriesProfile,
  }
}
