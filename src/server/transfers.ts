import type { Entry, Transfer } from "../lib/model"
import type { QueueItem } from "./inventory"
import type { Inspection } from "./media"

export function tracking(e: Entry) {
  return e.status === "queued" || (e.status === "shared" && !!e.sharedPending)
}

// Match a manager's own ID during a full sync. Between syncs fetch the
// catalogue IDs on queue rows only. Never match by a release or file name.
function matches(entry: Entry, task: QueueItem, managerId?: number) {
  const movie = entry.media.kind === "movie"
  if (!movie && (task.season == null || !entry.seasons.includes(task.season))) return false
  if (managerId != null) return task.id === managerId
  return movie
    ? entry.media.id === "movie-" + task.tmdbId
    : !!entry.media.tvdbId && entry.media.tvdbId === task.tvdbId
}

export function transferFor(
  entry: Entry,
  queue: QueueItem[] | undefined,
  checkedAt: number,
  inspection?: Inspection,
): Transfer {
  const previous = entry.transfer
  const base = {
    checkedAt,
    importedEpisodes: inspection ? inspection.importedEpisodes : previous?.importedEpisodes,
    expectedEpisodes: inspection ? inspection.expectedEpisodes : previous?.expectedEpisodes,
  }
  if (!queue) return { ...base, stage: "unavailable" }
  const matched = queue.filter((row) => matches(entry, row, inspection?.managerId))
  if (!matched.length) {
    if (base.importedEpisodes || (entry.media.kind === "tv" && entry.actual))
      return { ...base, stage: "partial" }
    // Leaving a queue is not proof of import. Wait for measured files. A
    // fresh inspection with no files goes back to waiting for a release.
    const checking =
      !inspection && previous && ["downloading", "importing", "checking"].includes(previous.stage)
    return { ...base, stage: checking ? "checking" : "waiting" }
  }
  // Sonarr can return an entire season pack once per episode. Its size and
  // remaining bytes describe the same download on every one of those rows.
  const unique = new Map<string | number, QueueItem>()
  for (const [index, row] of matched.entries()) {
    const key = row.downloadId?.trim().toLowerCase() || index
    const other = unique.get(key)
    if (!other || other.bytes < row.bytes) unique.set(key, row)
  }
  const jobs = [...unique.values()]
  const importing = (row: QueueItem) =>
    row.status === "completed" || ["importpending", "importing", "imported"].includes(row.tracked || "")
  let stage: Transfer["stage"] = "queued"
  if (matched.some((r) => r.status === "failed" || r.tracked?.startsWith("failed"))) stage = "failed"
  else if (
    matched.some(
      (r) =>
        r.tracked === "importblocked" || r.health === "error" || (r.health === "warning" && importing(r)),
    )
  )
    stage = "blocked"
  else if (
    jobs.some(
      (r) =>
        !importing(r) &&
        r.status !== "paused" &&
        (r.status === "downloading" || (r.bytes > 0 && r.bytes < (r.total || 0))),
    )
  )
    stage = "downloading"
  else if (jobs.some((r) => r.status === "paused")) stage = "paused"
  else if (jobs.every(importing)) stage = "importing"

  const result: Transfer = { ...base, stage, jobs: jobs.length }
  const total = jobs.reduce((sum, row) => sum + (row.total || 0), 0)
  if (Number.isSafeInteger(total) && jobs.every((r) => r.total && r.total >= r.bytes)) {
    result.total = total
    result.received = total - jobs.reduce((sum, row) => sum + row.bytes, 0)
  }
  const ongoing = jobs.filter((r) => !importing(r))
  if (stage === "downloading" && ongoing.every((r) => r.eta && r.eta > checkedAt))
    result.eta = Math.max(...ongoing.map((r) => r.eta!))
  return result
}
