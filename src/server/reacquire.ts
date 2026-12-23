import { z } from "zod"
import type { Media, RemovedUnit } from "../lib/model"
import type { Manager } from "./inventory"
import type { Actor, Store } from "./store"
import { demand } from "./errors"

export function previousRemovals(store: Store, actor: Actor, id: string) {
  if (!store.config.inventoryUrl) return []
  const admin = store.actor(actor).role === "admin"
  return store
    .all<RemovedUnit>(
      "SELECT data FROM removed_media WHERE room=? AND json_extract(data,'$.media.id')=? ORDER BY removed DESC",
      actor.room,
      id,
    )
    .filter((record) => admin || !record.legacy)
}

// Only these fields ever leave the server via media.recovery. The location,
// manager IDs and episode IDs below are used in memory for one approval only.
export type Recovery = { profileId: number; root: string; movie?: number; episodes: Map<number, number[]> }
export type Selection = { media: Media; plan?: Recovery }
type Info = {
  updatedAt?: string | null
  createdAt?: string | null
  downloadStatus?: unknown[] | null
  downloadStatus4k?: unknown[] | null
  status?: number | null
  status4k?: number | null
  seasons?:
    | {
        seasonNumber: number
        status?: number | null
        status4k?: number | null
        updatedAt?: string | null
        createdAt?: string | null
      }[]
    | null
  requests?:
    | {
        status?: number | null
        createdAt?: string | null
        seasons?: { seasonNumber: number; status?: number | null }[] | null
      }[]
    | null
}
const positive = z.number().int().positive()
const commands = z.array(z.object({ status: z.string(), name: z.string() }))
const episodes = z.array(
  z.object({
    seriesId: positive,
    id: positive,
    seasonNumber: z.number().int().nonnegative(),
    episodeNumber: z.number().int().nonnegative(),
    monitored: z.boolean(),
    hasFile: z.boolean(),
    airDateUtc: z.string().nullish(),
  }),
)
// A stale processing flag can be changed by Overseerr when Plex is scanned.
// Independently check the complete request list, dropping requester details.
const requestPage = z.object({
  pageInfo: z.object({ results: z.number().int().nonnegative() }),
  results: z.array(
    z.object({
      id: positive,
      status: z.number(),
      createdAt: z.string(),
      media: z.object({ mediaType: z.enum(["movie", "tv"]), tmdbId: positive }),
      seasons: z.array(z.object({ seasonNumber: z.number().int(), status: z.number() })).nullish(),
    }),
  ),
})
export async function noOpenRequests(id: string, get: (path: string) => Promise<unknown>) {
  const blocked = new Set<number>()
  const seen = new Set<number>()
  for (let p = 0; p < 20; p++) {
    const page = requestPage.parse(await get("request?take=100&skip=" + p * 100))
    for (const r of page.results) {
      if (seen.has(r.id)) return undefined
      seen.add(r.id)
      if (r.media.mediaType + "-" + r.media.tmdbId !== id || r.status === 3) continue
      if (!r.seasons?.length) blocked.add(0)
      else for (const s of r.seasons) if (s.status !== 3) blocked.add(s.seasonNumber)
    }
    if (seen.size === page.pageInfo.results) return blocked
    if (!page.results.length || seen.size > page.pageInfo.results) return undefined
  }
  return undefined
}
function externalWork(info: Info | undefined, record: RemovedUnit, otherRequests?: Set<number>) {
  if (!info) return false
  if (info.downloadStatus?.length || info.downloadStatus4k?.length) return true
  const number = record.season
  const season = info.seasons?.find((s) => s.seasonNumber === number)
  if (((number == null ? info.status4k : season?.status4k) ?? 0) > 1) return true
  const matching = (info.requests ?? []).filter(
    (req) =>
      req.status !== 3 &&
      (number == null ||
        !req.seasons?.length ||
        req.seasons.some((s) => s.seasonNumber === number && s.status !== 3)),
  )
  if (
    matching.some(
      (req) => req.status !== 2 || !req.createdAt || !(Date.parse(req.createdAt) < record.removed),
    )
  )
    return true
  const status = number == null ? info.status : season?.status
  // Overseerr may retain "processing" for a season indefinitely. Only
  // disregard it if it predates the verified removal, no request or download
  // remains and both provider queues have been explicitly reported.
  if (status === 2 || (status === 3 && !matching.length)) {
    const changed = number == null ? info.updatedAt : season?.updatedAt
    const created = number == null ? info.createdAt : season?.createdAt
    const stale =
      status === 3 &&
      Array.isArray(info.requests) &&
      Array.isArray(info.downloadStatus) &&
      Array.isArray(info.downloadStatus4k) &&
      changed &&
      Date.parse(changed) < Date.now() - 86400000 &&
      !!created &&
      Date.parse(created) < record.removed &&
      !!otherRequests &&
      !otherRequests.has(0) &&
      !otherRequests.has(number ?? 0)
    return !stale
  }
  return false
}

export function selectedRecovery(media: Media, numbers: number[]) {
  return (
    !!media.recovery && (media.kind === "movie" || numbers.some((n) => media.recovery!.seasons.includes(n)))
  )
}

// A deleted title can remain in Radarr or Sonarr with a stale "available"
// or "requested" flag. Only authorize an explicit, empty, archived selection.
// No manager listing, profile, monitoring, path or unrelated season is changed.
export async function recoveryOptions(
  media: Media,
  records: RemovedUnit[],
  info: Info | undefined,
  manager: Manager,
  get: (path: string) => Promise<unknown>,
  otherRequests?: Set<number>,
): Promise<Selection> {
  const movie = media.kind === "movie"
  const matches = manager.items.filter((i) =>
    movie ? media.id === "movie-" + i.tmdbId : !!media.tvdbId && media.tvdbId === i.tvdbId,
  )
  if (!matches.length) return { media }
  const row = matches[0]
  const prior = new Map<number, RemovedUnit>()
  for (const record of records) {
    const n = record.season ?? 0
    if (record.media.id !== media.id || movie !== (record.season == null)) continue
    if (!movie && (!n || record.media.tvdbId !== row.tvdbId)) continue
    if (!prior.has(n)) prior.set(n, record)
  }
  if (!prior.size) return { media }
  const candidates = [...prior.entries()].filter(([n, record]) => {
    if (externalWork(info, record, otherRequests)) return false
    if (movie)
      return row.hasFile === false && row.monitored === false && !row.sizeOnDisk && !row.movieFile?.size
    const s = row.seasons?.find((s) => s.seasonNumber === n)
    return (
      s?.statistics?.episodeFileCount === 0 &&
      s.statistics.sizeOnDisk === 0 &&
      media.seasons?.some((p) => p.number === n)
    )
  })
  // If the manager has the record, an ordinary new request must never slip
  // past a failed recheck, even for unmonitored seasons without a Seerr flag.
  if (movie && row.hasFile !== true && !row.movieFile?.size && !row.sizeOnDisk) {
    media = { ...media, external: "requested", plexUrl: undefined }
  } else if (!movie) {
    media = {
      ...media,
      seasons: media.seasons?.map((s) =>
        prior.has(s.number) && !s.external ? { ...s, external: "requested" } : s,
      ),
    }
  }
  if (
    matches.length !== 1 ||
    !row.rootFolderPath ||
    !candidates.length ||
    (row.tmdbId && media.id !== media.kind + "-" + row.tmdbId) ||
    manager.queue.some((q) => !q.id || q.id === row.id || !manager.items.some((i) => i.id === q.id))
  )
    return { media }
  const [work, series] = await Promise.all([
    get("command").then((v) => commands.parse(v)),
    movie ? [] : get("episode?seriesId=" + row.id).then((v) => episodes.parse(v)),
  ])
  if (
    work.some(
      (c) =>
        !["completed", "failed", "aborted", "cancelled", "orphaned"].includes(c.status.toLowerCase()) &&
        /search|download|import|rescan|refresh(movie|series)/i.test(c.name),
    )
  )
    return { media }
  const episodeMismatch: number[] = []
  const plan: Recovery = { profileId: row.qualityProfileId, root: row.rootFolderPath, episodes: new Map() }
  if (movie) plan.movie = row.id
  else
    for (const [n] of candidates) {
      const part = row.seasons?.find((s) => s.seasonNumber === n)
      const selected = series.filter((e) => e.seriesId === row.id && e.seasonNumber === n)
      const expected = media.seasons?.find((s) => s.number === n)?.episodes
      if (
        !part ||
        !selected.length ||
        !expected ||
        selected.length !== expected ||
        part.statistics?.totalEpisodeCount !== expected ||
        new Set(selected.map((e) => e.id)).size !== selected.length ||
        new Set(selected.map((e) => e.episodeNumber)).size !== selected.length
      ) {
        episodeMismatch.push(n)
        continue
      }
      if (
        selected.some(
          (e) =>
            e.hasFile ||
            (e.monitored && part.monitored !== false && row.monitored !== false) ||
            !e.airDateUtc ||
            !(Date.parse(e.airDateUtc) <= Date.now()),
        )
      )
        continue
      plan.episodes.set(
        n,
        selected.map((e) => e.id),
      )
    }
  if (episodeMismatch.length) media = { ...media, episodeMismatch: episodeMismatch.sort((a, b) => a - b) }
  if (!plan.movie && !plan.episodes.size) return { media }
  const remaining = media.seasons?.map((s) =>
    plan.episodes.has(s.number) ? { ...s, external: undefined } : s,
  )
  const partial = remaining?.some((s) => s.external === "available" || s.external === "partial")
  return {
    plan,
    media: {
      ...media,
      recovery: { profileId: plan.profileId, seasons: [...plan.episodes.keys()] },
      seasons: remaining,
      external: partial ? "partial" : remaining?.some((s) => s.external) ? "requested" : undefined,
      plexUrl: partial ? media.plexUrl : undefined,
    },
  }
}

export function recoveryCommand(
  plan: Recovery,
  media: Media,
  seasons: number[],
  profile: number,
  folder: string,
) {
  demand(
    profile === plan.profileId && plan.root === folder,
    "The stored profile or folder differs. Check the media service before requesting again.",
    409,
    "profile",
  )
  if (media.kind === "movie") {
    demand(plan.movie && seasons.length === 0, "Recheck the stored movie.", 409, "stale")
    return { name: "MoviesSearch", movieIds: [plan.movie] }
  }
  demand(
    seasons.length > 0 && seasons.every((n) => plan.episodes.has(n)),
    "Request removed seasons separately from new seasons.",
    409,
    "season",
  )
  const episodeIds = seasons.flatMap((n) => plan.episodes.get(n)!)
  demand(
    episodeIds.length && episodeIds.length === new Set(episodeIds).size,
    "Check the episode list before requesting this season again.",
    409,
    "season",
  )
  return { name: "EpisodeSearch", episodeIds }
}
