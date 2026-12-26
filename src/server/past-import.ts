import { createHash } from "node:crypto"
import { z } from "zod"
import type { Kind, RemovedUnit } from "../lib/model"
import { poster, type Manager } from "./inventory"
import type { Store } from "./store"
import { demand } from "./errors"

const page = z.object({
  totalRecords: z.number().int().nonnegative(),
  records: z.array(z.unknown()),
})
const row = z.object({
  id: z.number().int().positive(),
  date: z.string(),
  eventType: z.string(),
  seriesId: z.number().int().nullish(),
  movieId: z.number().int().nullish(),
  episodeId: z.number().int().nullish(),
  episode: z.object({ seasonNumber: z.number().int().nonnegative() }).nullish(),
  data: z
    .object({
      size: z.union([z.string().regex(/^\d+$/), z.number()]).optional(),
      reason: z.string().optional(),
      path: z.string().optional(),
    })
    .nullish(),
})
type Action = {
  kind: Kind
  date: number
  manager: number
  episode?: number
  season?: number
  bytes: number
  deleted: boolean
  fileKey?: string
  reason?: string
}
// Project away download names, paths, accounts, search terms and other fields.
// Read on explicit server-side import only, never during a normal client poll.
export async function pastEvents(kind: Kind, get: (path: string) => Promise<unknown>) {
  const actions: Action[] = []
  let count = 0
  for (let n = 1; n <= 200; n++) {
    const response = page.parse(
      await get(
        "history?page=" +
          n +
          "&pageSize=500&sortKey=date&sortDirection=descending" +
          (kind === "tv" ? "&includeEpisode=true" : ""),
      ),
    )
    for (const candidate of response.records) {
      const parsed = row.safeParse(candidate)
      if (!parsed.success) continue
      const event = parsed.data
      const deleted = event.eventType === (kind === "movie" ? "movieFileDeleted" : "episodeFileDeleted")
      if (!deleted && event.eventType !== "downloadFolderImported") continue
      const manager = kind === "movie" ? event.movieId : event.seriesId
      const date = Date.parse(event.date)
      if (!manager || !date || (kind === "tv" && (!event.episodeId || !event.episode?.seasonNumber))) continue
      const size = Number(event.data?.size) || 0
      actions.push({
        kind,
        date,
        manager,
        deleted,
        bytes: Number.isSafeInteger(size) && size > 0 ? size : 0,
        episode: event.episodeId ?? undefined,
        season: event.episode?.seasonNumber,
        reason: event.data?.reason,
        fileKey: event.data?.path ? createHash("sha256").update(event.data.path).digest("hex") : undefined,
      })
    }
    count += response.records.length
    if (count >= response.totalRecords) return actions.sort((a, b) => b.date - a.date)
    if (response.records.length === 0) break
  }
  throw Error("Incomplete history")
}

export function importHistory(store: Store, room: string, managers: Record<Kind, Manager>, events: Action[]) {
  const info = store.room(room)
  demand(
    !info.inventoryError &&
      info.volume &&
      !info.volume.missing &&
      !info.volume.unmatched &&
      !!info.library &&
      info.library.files > 0,
    "Verify the library before importing removal history.",
    503,
  )
  const current = store.inventory(room)
  const results: RemovedUnit[] = []
  const grouped = new Map<string, Action[]>()
  for (const event of events) {
    const id = event.kind + "-" + event.manager + "-" + (event.season ?? 0)
    if (!grouped.has(id)) grouped.set(id, [])
    grouped.get(id)!.push(event)
  }
  for (const group of grouped.values()) {
    group.sort((a, b) => b.date - a.date)
    const { kind, manager, season } = group[0]
    const service = managers[kind]
    const title = service.items.find((i) => i.id === manager)
    if (service.queue.some((q) => !service.items.some((i) => i.id === q.id))) continue
    if (!title?.tmdbId || !title.title || service.queue.some((q) => !q.id || q.id === manager)) continue
    const id = kind + "-" + title.tmdbId
    if (kind === "tv" && !title.tvdbId) continue
    if (
      current.some(
        (t) =>
          (t.media.id === id || (kind === "tv" && t.media.tvdbId === title.tvdbId)) &&
          (kind === "movie" || t.seasons.some((s) => s.number === season)),
      )
    )
      continue
    if (store.one("SELECT 1 FROM claims WHERE room=? AND media=? AND season=?", room, id, season ?? 0))
      continue
    if (store.one("SELECT 1 FROM holdings WHERE room=? AND unit=?", room, id + "-" + (season ?? 0))) continue
    const stats = title.seasons?.find((s) => s.seasonNumber === season)?.statistics
    if (
      kind === "movie"
        ? title.hasFile !== false || title.movieFile?.size || title.sizeOnDisk
        : stats?.episodeFileCount !== 0 || stats?.sizeOnDisk !== 0
    )
      continue
    const seen = new Set<number>()
    const files = new Set<string | number>()
    let bytes = 0,
      removed = 0,
      imported = 0
    for (const event of group) {
      const episode = event.episode ?? 0
      if (seen.has(episode)) continue
      seen.add(episode)
      if (
        !event.deleted ||
        !["Manual", "MissingFromDisk"].includes(event.reason || "") ||
        !event.bytes ||
        event.date > Date.now()
      )
        continue
      const key = event.fileKey || episode
      if (files.has(key)) continue
      files.add(key)
      bytes += event.bytes
      removed = Math.max(removed, event.date)
      const recorded = group.find(
        (e) => !e.deleted && e.episode === event.episode && e.date < event.date && e.bytes === event.bytes,
      )
      if (recorded) imported = Math.max(imported, recorded.date)
    }
    if (!removed || !bytes || !Number.isSafeInteger(bytes)) continue
    const source = kind === "movie" ? "Radarr" : "Sonarr"
    results.push({
      id: "past-" + id + "-" + (season ?? 0) + "-" + removed,
      legacy: true,
      media: {
        id,
        kind,
        title: title.title.slice(0, 210),
        year: title.year || 0,
        synopsis: (title.overview || "").slice(0, 2500),
        genres: [],
        poster: poster(title),
        artworkFetchedAt: Date.now(),
        tvdbId: title.tvdbId ?? undefined,
      },
      season,
      added: 0,
      imported: imported || undefined,
      removed,
      bytes,
      files: files.size,
      profileName:
        info.profiles.find((p) => p.id === title.qualityProfileId && p.kind === kind)?.name ?? source,
    })
  }
  return store.transaction(() => {
    let movies = 0,
      seasons = 0
    for (const past of results) {
      if (
        store.one(
          "SELECT 1 FROM removed_media WHERE room=? AND json_extract(data,'$.media.id')=? AND coalesce(json_extract(data,'$.season'),0)=? AND removed>=?",
          room,
          past.media.id,
          past.season ?? 0,
          past.removed,
        )
      )
        continue
      const inserted = store.run(
        "INSERT OR IGNORE INTO removed_media VALUES(?,?,?,?)",
        past.id,
        room,
        past.removed,
        JSON.stringify(past),
      )
      if (inserted.changes) {
        if (past.media.kind === "movie") movies++
        else seasons++
      }
    }
    if (movies + seasons > 0)
      store.event(
        { id: "system", room },
        "Imported prior removals",
        movies + " movies · " + seasons + " seasons · admin only",
      )
    return { movies, seasons }
  })
}
