import { randomUUID } from "node:crypto"
import {
  charging,
  type Entry,
  type Playback,
  type RemovedUnit,
  type ReviewReport,
  type ReviewRule,
  type ReviewUnit,
  type StoredUnit,
} from "../lib/model"
import type { Actor, Store } from "./store"
import type { Index } from "./inventory"
import { demand } from "./errors"

const day = 86_400_000
const reviewDays = 30
const confirmationDelay = 40_000
const idFor = (media: string, n?: number) => media + "-" + (n ?? 0)
type Holding = StoredUnit & { missingSince?: number; queued?: boolean; linked?: boolean }
function holdings(store: Store, room: string) {
  return store.all<Holding>("SELECT data FROM holdings WHERE room=?", room)
}
// The previous inventory stops listing an unassigned season after its first
// missing scan. Retain the identity for subsequent episode-level checks.
export function priorSeasons(store: Store, room: string) {
  return holdings(store, room).flatMap((u) =>
    u.media.kind === "tv" && u.season != null ? [{ media: u.media, seasons: [u.season] }] : [],
  )
}
function save(store: Store, room: string, unit: Holding) {
  store.run(
    "INSERT INTO holdings VALUES(?,?,?) ON CONFLICT(room,unit) DO UPDATE SET data=excluded.data WHERE holdings.data<>excluded.data",
    room,
    unit.id,
    JSON.stringify(unit),
  )
}
export function archive(store: Store, room: string) {
  return store.all<RemovedUnit>("SELECT data FROM removed_media WHERE room=? ORDER BY removed DESC", room)
}
function evidence(index: Index, unit: StoredUnit) {
  const { media, season } = unit
  const manager = index.managers[media.kind]
  const matches = manager.items.filter((m) =>
    media.kind === "tv" && media.tvdbId
      ? m.tvdbId === media.tvdbId
      : media.id === media.kind + "-" + m.tmdbId,
  )
  const queued = manager.queue.some(
    (q) =>
      q.id == null ||
      !manager.items.some((m) => m.id === q.id) ||
      (matches.some((m) => m.id === q.id) && (season == null || q.season == null || season === q.season)),
  )
  if (queued || matches.length > 1) return { queued: true, absent: false }
  const row = matches[0]
  if (!row) return { queued: false, absent: !media.id.startsWith("plex-") }
  if (media.kind === "movie")
    return {
      queued: false,
      absent: row.monitored === false && row.hasFile === false && !row.movieFile?.size && !row.sizeOnDisk,
    }
  const part = row.seasons?.find((s) => s.seasonNumber === season)
  return {
    queued: false,
    absent:
      !!part &&
      (part.monitored === false || row.monitored === false || part.allUnmonitored === true) &&
      part.statistics?.episodeFileCount === 0 &&
      part.statistics?.sizeOnDisk === 0,
  }
}

// A completed file can decrease in size without becoming a new download.
// Only reconcile ready work actually seen on this volume. Never release a
// pending request just because its files have not arrived yet.
function reconcile(
  store: Store,
  room: string,
  index: Index,
  entry: Entry,
  present: Map<string, Holding>,
  removed: Set<string>,
  confirming: Map<string, number>,
) {
  const eligible =
    entry.status === "ready" ||
    entry.status === "removal" ||
    (entry.status === "shared" && !entry.sharedPending) ||
    entry.inventoryHold
  if (!eligible || !entry.actual) return false
  const numbers = entry.seasons.length ? entry.seasons : [0]
  const remaining = numbers.filter((n) => !removed.has(idFor(entry.media.id, n)))
  const found = remaining.map((n) => present.get(idFor(entry.media.id, n)))
  const allPresent = found.every((u) => u && !u.linked && u.bytes > 0)
  const verified = entry.origin === "plex" || entry.measured
  const item = index.items.find((i) => i.media.id === entry.media.id)
  if (!verified && (!allPresent || remaining.length !== numbers.length)) return false
  if (entry.origin !== "plex" && item?.profileId && item.profileId !== entry.profileId) return false
  const next: Entry = { ...entry, verifyAfter: undefined }
  if (!remaining.length) {
    next.status = "removed"
    next.actual = undefined
    next.seasonBytes = undefined
    next.inventoryHold = undefined
    next.note = "Removal confirmed on the media drive. Storage released."
  } else if (allPresent && item) {
    if (next.inventoryHold && next.status === "attention") next.status = "ready"
    if (next.inventoryHold) next.note = undefined
    next.inventoryHold = undefined
    next.measured = true
    next.actual = found.reduce((n, u) => n + u!.bytes, 0)
    next.estimate = next.actual
    if (entry.origin === "plex") next.media = item.media
    else next.media = { ...entry.media, plexUrl: item.media.plexUrl || entry.media.plexUrl }
    if (entry.seasons.length) {
      next.seasons = remaining
      next.seasonBytes = Object.fromEntries(remaining.map((n, i) => [n, found[i]!.bytes]))
    }
  } else {
    if (entry.status === "ready") next.status = "attention"
    next.inventoryHold = true
    next.estimate = entry.actual
    const due = remaining.map((n) => confirming.get(idFor(entry.media.id, n)) || 0)
    if (due.every(Boolean)) next.verifyAfter = Math.max(...due)
    next.note = next.verifyAfter
      ? "First check passed. Keep Reelspace open for the second check in about a minute. Storage is held until then."
      : "Checking for missing files. Storage is held until the drive and media services agree."
    if (
      remaining.length < numbers.length &&
      entry.seasonBytes &&
      remaining.every((n) => entry.seasonBytes?.[n])
    ) {
      next.seasons = remaining
      next.seasonBytes = Object.fromEntries(remaining.map((n) => [n, entry.seasonBytes![n]]))
      next.actual = remaining.reduce((n, k) => n + entry.seasonBytes![k], 0)
      next.estimate = next.actual
    }
  }
  if (
    next.status !== entry.status ||
    next.actual !== entry.actual ||
    next.inventoryHold !== entry.inventoryHold ||
    next.verifyAfter !== entry.verifyAfter
  ) {
    next.updated = Math.max(Date.now(), entry.updated + 1)
    const gone = numbers.filter((n) => !remaining.includes(n))
    const part = entry.seasons.length && gone.length ? " · S" + gone.join(", S") : ""
    store.event(
      { id: "system", room },
      gone.length ? "Removal confirmed" : "Storage updated",
      entry.media.title + part,
      entry.ownerId,
    )
  }
  if (JSON.stringify(entry) !== JSON.stringify(next)) store.putEntry(room, next)
  return true
}

// Synchronous with inventory replacement and quota reconciliation. No network
// activity in this transaction. There is no file deletion path in Reelspace.
export function recordScan(store: Store, room: string, index: Index) {
  const before = store.room(room)
  const prior = new Map(holdings(store, room).map((u) => [u.id, u]))
  const present = new Map<string, Holding>()
  const removed = new Set<string>()
  const confirming = new Map<string, number>()
  const now = index.summary.updated
  const trustworthy = !index.volume.missing && !index.volume.unmatched
  for (const title of index.items) {
    const media = title.media
    for (const portion of title.seasons.length ? title.seasons : [undefined]) {
      const season = portion?.number
      const id = idFor(media.id, season)
      const old = prior.get(id)
      const bytes = portion?.bytes ?? title.bytes
      const files = portion?.files ?? title.files
      const added = portion?.added ?? title.added
      const imported = portion?.imported ?? title.imported
      const changed =
        old && (old.bytes !== bytes || old.files !== files || old.added !== added || !!old.missingSince)
      const unit: Holding = {
        id,
        media: portion?.plexUrl ? { ...media, plexUrl: portion.plexUrl } : media,
        season,
        bytes,
        files,
        added,
        imported: imported ?? (!changed ? old?.imported : undefined),
        revision: (old?.revision ?? 1) + (changed ? 1 : 0),
        protected: old?.protected,
        reviewAfter: old?.reviewAfter,
        profileName: title.profileName,
        linked: title.linked,
      }
      unit.queued = evidence(index, unit).queued
      save(store, room, unit)
      present.set(id, unit)
      prior.delete(id)
    }
  }
  for (const unit of prior.values()) {
    const evidenceNow = evidence(index, unit)
    const ready =
      trustworthy &&
      !unit.linked &&
      evidenceNow.absent &&
      !before.inventoryError &&
      (!before.volume || before.volume.total === index.volume.total)
    if (ready && unit.missingSince && now - unit.missingSince >= confirmationDelay) {
      const { media, season, added, imported, files, bytes, profileName } = unit
      const past: RemovedUnit = {
        id: randomUUID(),
        media: {
          ...media,
          external: undefined,
          plexUrl: undefined,
          diskFormat: undefined,
          seasons: undefined,
          seriesProfile: undefined,
        },
        season,
        added,
        imported,
        files,
        bytes,
        profileName,
        removed: now,
      }
      store.run("INSERT INTO removed_media VALUES(?,?,?,?)", past.id, room, now, JSON.stringify(past))
      store.run("DELETE FROM holdings WHERE room=? AND unit=?", room, unit.id)
      removed.add(unit.id)
    } else {
      const missingSince = ready ? (unit.missingSince ?? now) : undefined
      if (missingSince) confirming.set(unit.id, missingSince + confirmationDelay)
      save(store, room, { ...unit, missingSince })
    }
  }
  const observed = new Set<string>()
  for (const entry of store.entries(room)) {
    if (reconcile(store, room, index, entry, present, removed, confirming)) observed.add(entry.id)
  }
  return observed
}

export function protection(store: Store, a: Actor, id: string, rule: ReviewRule, revision: number) {
  store.transaction(() => {
    store.actor(a, true)
    const row = store.one("SELECT data FROM holdings WHERE room=? AND unit=?", a.room, id)
    demand(row, "This file is no longer in the library.", 409, "stale")
    const unit: Holding = JSON.parse(String(row.data))
    demand(
      unit.revision === revision && !unit.missingSince && store.title(a.room, unit.media.id),
      "This item changed. Refresh before continuing.",
      409,
      "stale",
    )
    unit.protected = rule === "keep" || undefined
    unit.reviewAfter = rule === "later" ? Date.now() + reviewDays * day : undefined
    unit.revision++
    save(store, a.room, unit)
    store.event(
      a,
      rule === "keep"
        ? "Protected from cleanup"
        : rule === "later"
          ? "Postponed review"
          : "Cleared protection",
      unit.media.title + (unit.season != null ? " · S" + unit.season : ""),
    )
  })
}

export function report(
  store: Store,
  a: Actor,
  activity: { events: Playback[]; truncated: boolean } | undefined,
): ReviewReport {
  store.actor(a, true)
  const room = store.room(a.room)
  const now = Date.now()
  const events = activity?.events ?? []
  const byId = new Map<string, Playback[]>()
  for (const event of events) {
    if (!event.mediaId || (event.kind === "tv" && event.season == null)) continue
    const id = idFor(event.mediaId, event.season)
    if (!byId.has(id)) byId.set(id, [])
    byId.get(id)!.push(event)
  }
  const live = store.entries(a.room).filter((e) => charging(e.status) || e.status === "shared")
  const shelf = new Set(
    store
      .inventory(a.room)
      .flatMap((t) =>
        t.seasons.length ? t.seasons.map((s) => idFor(t.media.id, s.number)) : [idFor(t.media.id)],
      ),
  )
  const driveAvailable =
    !!room.volume &&
    !room.inventoryError &&
    !room.volume.missing &&
    !room.volume.unmatched &&
    !!room.library &&
    now - room.library.updated < 180000
  const units = holdings(store, a.room)
    .filter((u) => shelf.has(u.id))
    .map((u): ReviewUnit => {
      const { queued, linked, missingSince, ...item } = u
      const logs = byId.get(item.id) ?? []
      const plays = logs.filter((p) => p.event === "watched")
      const progress = logs.filter((p) => p.event === "resume")
      const lastActivity = logs[0]?.at
      const added = Math.max(item.added, item.imported || 0)
      const reviewAt = added ? Math.max(added, lastActivity || 0) + day * reviewDays : undefined
      const claim = live.find(
        (e) => e.media.id === item.media.id && (item.season == null || e.seasons.includes(item.season)),
      )
      const reason: ReviewUnit["reason"] = item.protected
        ? "protected"
        : item.reviewAfter && item.reviewAfter > now
          ? "later"
          : !driveAvailable || missingSince
            ? "offline"
            : !activity ||
                activity.truncated ||
                linked ||
                !added ||
                !item.bytes ||
                item.media.diskFormat ||
                item.media.id.startsWith("plex-")
              ? "uncertain"
              : queued
                ? "active"
                : claim
                  ? "requested"
                  : progress.length
                    ? "resume"
                    : added > now - day * reviewDays
                      ? "new"
                      : reviewAt && reviewAt > now
                        ? "recent"
                        : "eligible"
      return {
        ...item,
        reason,
        lastPlayed: plays[0]?.at,
        plays: plays.length,
        viewers: new Set(logs.map((e) => e.name)).size,
        lastActivity,
        inProgress: progress.length,
        reviewAt,
      }
    })
  units.sort((a, b) => Number(b.reason === "eligible") - Number(a.reason === "eligible") || b.bytes - a.bytes)
  return {
    units,
    events,
    archive: archive(store, a.room),
    days: reviewDays,
    synced: room.library?.updated || 0,
    free: room.volume?.free || 0,
    truncated: !!activity?.truncated,
    historyAvailable: !!activity,
    driveAvailable,
  }
}
