import { Check, CircleAlert } from "lucide-react"
import { describeSize, type Entry, type Transfer } from "@/lib/model"
import { Progress } from "./ui/progress"

const stages: Record<Transfer["stage"], [string, string]> = {
  waiting: ["Approved", "Waiting for a matching release."],
  queued: ["Queued", "Waiting for the download to start."],
  downloading: ["Downloading", "Transferring files."],
  paused: ["Paused", "The download is paused."],
  importing: ["Importing", "The download finished. Checking the library for the files."],
  checking: ["Checking files", "Waiting for the library to confirm the import."],
  partial: ["Partly imported", "Waiting for the remaining episodes."],
  blocked: ["Import blocked", "An admin needs to check the import. Storage is still reserved."],
  failed: ["Download failed", "An admin needs to check the download. Storage is still reserved."],
  unavailable: ["Update delayed", "The queue is unavailable. We’ll check again automatically."],
}

export function inDelivery(entry: Entry) {
  return entry.status === "queued" || entry.status === "sending" || !!entry.sharedPending
}

export function deliveryLabel(e: Entry) {
  if (e.verifyAfter) return "Checking removal"
  if (inDelivery(e) && e.transfer) return stages[e.transfer.stage][0]
  if (e.sharedPending) return "Processing"
}

export function needsHelp(e: Entry) {
  return e.transfer?.stage === "blocked" || e.transfer?.stage === "failed"
}

const clock = (value: number) =>
  new Date(value).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })

export function Delivery({ entry, demo }: { entry: Entry; demo: boolean }) {
  const t = entry.transfer
  const active = inDelivery(entry)
  const pending = entry.status === "pending"
  const done = entry.status === "ready" && !entry.origin
  if (!active && !pending && !done) return null
  const issue = needsHelp(entry)
  const importing = t && ["importing", "checking", "blocked", "partial"].includes(t.stage)
  const current = done ? 3 : importing ? 2 : pending || entry.status === "sending" ? 0 : 1
  const transfer =
    t && t.total && t.received != null && ["downloading", "paused", "queued"].includes(t.stage)
      ? { received: t.received, total: t.total, percent: Math.floor((100 * t.received) / t.total) }
      : undefined
  const info = []
  if (entry.autoApproved) info.push("Auto-approved")
  if (t?.jobs && t.jobs > 1) info.push(t.jobs + " downloads")
  if (transfer) info.push(describeSize(transfer.received) + " of " + describeSize(transfer.total))
  if (t?.eta && t.eta > t.checkedAt) {
    const minutes = Math.ceil((t.eta - t.checkedAt) / 60_000)
    info.push(
      "About " +
        (minutes < 60 ? minutes + " min" : Math.floor(minutes / 60) + " hr " + (minutes % 60) + " min") +
        " left",
    )
  }
  if (t?.expectedEpisodes && t.importedEpisodes != null)
    info.push(t.importedEpisodes + " of " + t.expectedEpisodes + " episodes imported")
  if (demo && active) info.push("Demo transfer")
  else if (t) info.push("Checked " + clock(t.checkedAt))
  const description = pending
    ? "Waiting for approval."
    : entry.status === "sending"
      ? "Sending to the library."
      : done
        ? "Import complete" +
          (entry.completedAt
            ? " · " +
              new Date(entry.completedAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }) +
              ", " +
              clock(entry.completedAt)
            : "")
        : t
          ? stages[t.stage][1]
          : "Waiting for a download update."
  return (
    <div className={"delivery" + (issue ? " needs-help" : "") + (done ? " finished" : "")}>
      <ol aria-label={"Request progress for " + entry.media.title}>
        {["Requested", "Download", "Import", "Done"].map((label, index) => {
          const complete = index < current || done
          return (
            <li
              key={label}
              aria-current={current === index ? "step" : undefined}
              className={complete ? "passed" : current === index ? "current" : ""}
            >
              <span aria-hidden="true">
                {complete ? <Check /> : current === index && issue ? <CircleAlert /> : <i />}
              </span>
              {label}
            </li>
          )
        })}
      </ol>
      {(transfer || (!demo && t?.stage === "partial" && entry.progress != null)) && (
        <div className="transfer-meter">
          <Progress
            value={transfer?.percent ?? entry.progress}
            aria-label={transfer ? "Download progress" : "Episode import progress"}
          />
          <strong>{transfer?.percent ?? entry.progress}%</strong>
        </div>
      )}
      <p>{[...(!transfer ? [description] : []), ...info].join(" · ")}</p>
    </div>
  )
}
