"use client"
import { useState } from "react"
import {
  ArrowDownWideNarrow,
  ArrowUpRight,
  Check,
  CheckCheck,
  Clock3,
  HardDrive,
  Inbox,
  RefreshCw,
  Trash2,
  Undo2,
  X,
} from "lucide-react"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { Checkbox } from "./ui/checkbox"
import { Filters, Filter } from "./filters"
import { MoreSpace } from "./space"
import { Delivery, deliveryLabel, inDelivery, needsHelp } from "./delivery"
import { Art, Empty, ErrorLine, Meter, Modal, PageHead, SelectField, StatusTag } from "./common"
import {
  charging,
  cost,
  describeSize,
  remaining,
  namesForSeasons,
  canChooseSeasons,
  type Entry,
  type Media,
  type State,
  type Decision,
} from "@/lib/model"
import { errorText, shortDate, type Mutate, type Page } from "@/lib/client"
type Props = { state: State; mutate: Mutate; go: (p: Page) => void; onOpen: (media: Media) => void }
const labels: Record<Decision, string> = {
  approve: "Approve",
  cancel: "Cancel request",
  decline: "Decline",
  remove: "Request removal",
  share: "Move to shared",
  restore: "Keep title",
  verify: "Confirm removal",
  complete: "Finish import",
}
const details: Record<Decision, string> = {
  approve:
    "Send this title to the configured media service. The final file size may differ from the reservation.",
  cancel: "Cancel before approval to release the entire reservation immediately.",
  decline: "This returns the reserved space to the requester. You can include a short reason.",
  remove:
    "An admin will review this title before freeing your storage. Your files and quota stay unchanged until then.",
  share:
    "Keep the media for everyone and move its cost to the shared server pool. The requester gets their space back.",
  restore: "Withdraw the removal request and keep the title in your storage.",
  verify:
    "Remove the title in your media services first. Reelspace will check that it’s gone before releasing the space. This button does not delete files.",
  complete: "Simulate an import in this demo library.",
}
const demoInstructions: Partial<Record<Decision, string>> = {
  approve: "Start a simulated download. Follow it in Downloads and choose Finish import when you’re ready.",
  verify: "Release this reservation in the demo library. No real files will be touched.",
}
export function SyncButton({ mutate }: { mutate: Mutate }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  return (
    <div className="sync-control">
      <Button
        variant="outline"
        disabled={busy}
        onClick={async () => {
          setBusy(true)
          setError("")
          try {
            const data = await mutate("sync", {})
            setError(data.state?.server?.error || "")
          } catch (e) {
            setError(errorText(e))
          } finally {
            setBusy(false)
          }
        }}
      >
        <RefreshCw className={busy ? "animate-spin" : ""} />
        {busy ? "Syncing…" : "Sync library"}
      </Button>
      <ErrorLine text={error} />
    </div>
  )
}
function decisionMessage(entry: Entry, choice: Decision, state: State) {
  if (state.demo) return demoInstructions[choice] || details[choice]
  if (choice === "verify") {
    const manager = entry.media.kind === "movie" ? "Radarr" : "Sonarr"
    const tracked = !!state.library && !!(entry.measured || entry.origin === "plex" || entry.inventoryHold)
    const action = entry.media.diskFormat ? manager : manager + " or Plex"
    const steps = entry.verifyAfter
      ? "The first check passed. Check again after 40 seconds or leave Reelspace open for the next sync."
      : "Remove the selected files in " +
        action +
        " first. " +
        (tracked
          ? "Reelspace checks twice, at least 40 seconds apart."
          : "Reelspace checks the library and request queue.")
    return steps + " This check never deletes files."
  }
  if (choice === "share" && (entry.status === "ready" || entry.status === "removal")) {
    const where = entry.media.diskFormat ? "the file on disk" : "this title in Plex"
    const whose = entry.ownerId === state.me.id ? "your" : "the requester’s"
    return (
      "Keep " +
      where +
      " and return " +
      describeSize(cost(entry), true) +
      " to " +
      whose +
      " allowance. Free space on the drive stays the same."
    )
  }
  if (choice === "remove" && state.me.role === "admin")
    return "Mark this for review. The files stay on disk and still count toward your limit. Choose Move to shared to keep them and release personal storage."
  if (choice === "approve" && entry.reacquire)
    return (
      (entry.media.kind === "movie"
        ? "Search Radarr once for this removed movie."
        : "Search Sonarr once for the selected episodes.") +
      " This uses the existing profile and leaves monitoring unchanged. A download isn’t guaranteed."
    )
  return details[choice]
}

function Confirm({
  entry,
  choice,
  close,
  state,
  mutate,
}: {
  entry: Entry
  choice: Decision
  close: () => void
  state: State
  mutate: Mutate
}) {
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState(false)
  const [note, setNote] = useState("")
  const [error, setError] = useState("")
  const [selected, setSelected] = useState<number[]>([])
  const choose = choice === "remove" && canChooseSeasons(entry)
  const bytes = selected.reduce((sum, n) => sum + (entry.seasonBytes?.[n] || 0), 0)
  const verifying = choice === "verify" && !state.demo
  const label = verifying ? "Verify removal" : labels[choice]
  const destructive = !verifying && ["remove", "verify", "cancel", "decline"].includes(choice)
  const message = decisionMessage(entry, choice, state)
  const requester = state.users?.find((p) => p.id === entry.ownerId)
  return (
    <Modal
      title={label + "?"}
      onClose={() => {
        if (!busy) close()
      }}
      subtitle={message}
    >
      <div className="confirm-title">
        <Art media={entry.media} />
        <div>
          <strong>{entry.media.title}</strong>
          {requester && <p>Requested by {requester.id === state.me.id ? "you" : requester.name}</p>}
          <p>
            {[
              namesForSeasons(entry.seasons),
              entry.profileName,
              describeSize(cost(entry) || entry.actual || entry.estimate),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
      </div>
      {verifying && entry.media.plexUrl && !entry.inventoryHold && (
        <Button asChild variant="secondary">
          <a href={entry.media.plexUrl} target="_blank" rel="noreferrer">
            Open in Plex <ArrowUpRight />
          </a>
        </Button>
      )}
      {choice === "decline" && (
        <label className="field">
          Reason (optional)
          <Input
            value={note}
            maxLength={300}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Already in the library"
          />
        </label>
      )}
      {choose && (
        <div className="season-picker">
          <div className="between">
            <strong>Seasons to remove</strong>
            <button
              className="link-button"
              disabled={busy}
              onClick={() => setSelected(selected.length === entry.seasons.length ? [] : entry.seasons)}
            >
              {selected.length === entry.seasons.length ? "Clear" : "Select all"}
            </button>
          </div>
          <div className="season-grid">
            {entry.seasons.map((n) => (
              <label key={n}>
                <Checkbox
                  disabled={busy}
                  checked={selected.includes(n)}
                  onCheckedChange={(value) =>
                    setSelected((s) => (value ? [...s, n] : s.filter((v) => v !== n)))
                  }
                />
                <span>
                  Season {n}
                  <small>{describeSize(entry.seasonBytes![n])}</small>
                </span>
              </label>
            ))}
          </div>
          <p className="hint">
            {selected.length
              ? describeSize(bytes) + " would be released after approval. Other seasons stay in your storage."
              : "Select at least one season. You can withdraw the request before review."}
          </p>
        </div>
      )}
      <ErrorLine text={error} />
      <div className="actions">
        <Button disabled={busy} variant="secondary" onClick={close}>
          {review ? "Close" : "Go back"}
        </Button>
        {!review && (
          <Button
            disabled={busy || (choose && !selected.length)}
            variant={destructive ? "destructive" : "default"}
            onClick={async () => {
              setBusy(true)
              setError("")
              try {
                const data = await mutate("decide", {
                  id: entry.id,
                  decision: choice,
                  note: note || undefined,
                  ...(choose ? { seasons: selected } : {}),
                })
                const changed = data.state?.entries.find((e) => e.id === entry.id)
                if (changed?.status === "attention" && !changed.verifyAfter) {
                  setReview(true)
                  setError(changed.note || "Check the request status.")
                } else close()
              } catch (e) {
                setError(errorText(e))
              } finally {
                setBusy(false)
              }
            }}
          >
            {busy ? "Working…" : label}
          </Button>
        )}
      </div>
    </Modal>
  )
}
function EntryList({
  entries,
  state,
  mutate,
  onOpen,
  storage = false,
}: {
  entries: Entry[]
  state: State
  mutate: Mutate
  onOpen: Props["onOpen"]
  storage?: boolean
}) {
  const [review, setReview] = useState<{ entry: Entry; choice: Decision } | null>(null)
  const admin = state.me.role === "admin"
  return (
    <div className="entry-list">
      {entries.map((e) => {
        const mine = e.ownerId === state.me.id
        const owner = state.users?.find((u) => u.id === e.ownerId)
        const decide = (choice: Decision) => setReview({ entry: e, choice })
        const stored = ["ready", "removal", "shared"].includes(e.status)
        return (
          <article className="entry" key={e.id} id={"entry-" + e.id} tabIndex={-1}>
            <button className="entry-info" onClick={() => onOpen(e.media)}>
              <Art media={e.media} />
              <span className="entry-copy">
                <span className="entry-title">{e.media.title}</span>
                <span>
                  {[namesForSeasons(e.seasons), e.profileName, e.media.year || ""]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                <span>
                  {!storage && admin ? (mine ? "You" : owner?.name || "Shared library") + " · " : ""}
                  {shortDate(e.created)}
                </span>
              </span>
            </button>
            <div className="entry-status">
              <StatusTag
                status={
                  needsHelp(e)
                    ? "attention"
                    : e.returnedToShared
                      ? "shared"
                      : e.sharedPending
                        ? "queued"
                        : e.status
                }
                label={deliveryLabel(e)}
              />
            </div>
            <div className="entry-size">
              <strong>{describeSize(cost(e) || e.actual || e.estimate)}</strong>
              <small>
                {e.inventoryHold
                  ? "Held"
                  : e.sharedPending
                    ? "Shared"
                    : stored
                      ? "Stored"
                      : charging(e.status)
                        ? "Reserved"
                        : "Released"}
              </small>
            </div>
            <div className="entry-actions">
              {e.status === "pending" && (
                <>
                  {admin && !storage && (
                    <>
                      <Button size="sm" onClick={() => decide("approve")} disabled={!state.server?.writes}>
                        <Check />
                        Approve
                      </Button>
                      {!mine && (
                        <Button variant="secondary" size="sm" onClick={() => decide("decline")}>
                          <X />
                          Decline
                        </Button>
                      )}
                    </>
                  )}
                  {mine && (
                    <Button variant="secondary" size="sm" onClick={() => decide("cancel")}>
                      Cancel request
                    </Button>
                  )}
                </>
              )}
              {e.status === "ready" && mine && (
                <Button variant="secondary" size="sm" onClick={() => decide("remove")}>
                  <Trash2 />
                  Request removal
                </Button>
              )}
              {e.status === "ready" && admin && (!mine || !state.demo) && (
                <Button variant="secondary" size="sm" onClick={() => decide("share")}>
                  Move to shared
                </Button>
              )}
              {e.status === "removal" && mine && !e.inventoryHold && (
                <Button variant="secondary" size="sm" onClick={() => decide("restore")}>
                  <Undo2 />
                  Keep title
                </Button>
              )}
              {admin && e.status === "queued" && state.demo && (
                <Button variant="secondary" size="sm" onClick={() => decide("complete")}>
                  <CheckCheck />
                  Finish import
                </Button>
              )}
              {admin &&
                (!storage || (!state.demo && (e.status === "removal" || e.inventoryHold))) &&
                ["removal", "attention", "shared", "queued"].includes(e.status) && (
                  <>
                    {!e.inventoryHold && ["removal", "attention"].includes(e.status) && (
                      <Button variant="secondary" size="sm" onClick={() => decide("share")}>
                        Move to shared
                      </Button>
                    )}
                    {!(state.demo && e.status === "queued") && (
                      <Button variant="outline" size="sm" onClick={() => decide("verify")}>
                        {state.demo ? "Confirm removal" : "Verify removal"}
                      </Button>
                    )}
                  </>
                )}
              {stored && !e.inventoryHold && e.media.plexUrl && (
                <Button asChild variant="outline" size="sm">
                  <a href={e.media.plexUrl} target="_blank" rel="noreferrer">
                    Plex <ArrowUpRight />
                  </a>
                </Button>
              )}
            </div>
            {(!storage || inDelivery(e)) && <Delivery entry={e} demo={state.demo} />}
            {e.note ? (
              <p className="entry-note">{e.note}</p>
            ) : (
              admin &&
              !state.demo &&
              e.status === "removal" && (
                <p className="entry-note">
                  Move to shared keeps the file. Verify removal checks for files you already deleted.
                </p>
              )
            )}
          </article>
        )
      })}
      {review && (
        <Confirm
          entry={review.entry}
          choice={review.choice}
          state={state}
          mutate={mutate}
          close={() => setReview(null)}
        />
      )}
    </div>
  )
}
export function Requests(props: Props) {
  const { state, mutate, go } = props
  const admin = state.me.role === "admin"
  const [tab, setTab] = useState("all")
  const [person, setPerson] = useState("")
  const [query, setQuery] = useState("")
  const targets = state.entries.filter(
    (e) =>
      (!person || e.ownerId === person) && e.media.title.toLowerCase().includes(query.trim().toLowerCase()),
  )
  const review = (e: Entry) => ["pending", "removal", "attention"].includes(e.status) || needsHelp(e)
  const list = targets.filter(
    (e) =>
      tab === "all" ||
      (tab === "review" && review(e)) ||
      (tab === "progress" && inDelivery(e)) ||
      (tab === "available" && !e.sharedPending && ["ready", "shared"].includes(e.status)) ||
      (tab === "history" && !charging(e.status) && e.status !== "shared"),
  )
  return (
    <section className="inside container-in narrow">
      <PageHead title="Requests" action={admin ? <SyncButton mutate={mutate} /> : undefined}>
        {admin
          ? "Review requests and manage the shared library."
          : "Track approvals, imports and cancellations."}
      </PageHead>
      {admin && !state.server?.writes && (
        <p className="notice">Requests can be reviewed. Live delivery is disabled in the server settings.</p>
      )}
      <div className="toolbar">
        <Input
          type="search"
          value={query}
          aria-label="Filter requests"
          placeholder="Filter by title"
          onChange={(e) => setQuery(e.target.value)}
        />
        {admin && (
          <SelectField label="Requester" value={person} onChange={setPerson}>
            <option value="">Everyone</option>
            {state.users?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.id === state.me.id ? "My requests" : p.name}
              </option>
            ))}
          </SelectField>
        )}
      </div>
      <Filters value={tab} onChange={setTab} label="Request status">
        <Filter value="all">All</Filter>
        <Filter value="review">
          {admin ? "Needs review" : "Pending"} ({targets.filter(review).length})
        </Filter>
        <Filter value="progress">Downloads ({targets.filter(inDelivery).length})</Filter>
        <Filter value="available">Available</Filter>
        <Filter value="history">Closed</Filter>
      </Filters>
      {list.length ? (
        <EntryList entries={list} {...props} />
      ) : (
        <Empty
          icon={<Inbox />}
          title="No requests here"
          action={
            <Button variant="secondary" onClick={() => go("discover")}>
              Discover titles
            </Button>
          }
        >
          Requests matching this view will appear here.
        </Empty>
      )}
    </section>
  )
}
export function Storage(props: Props) {
  const { state, go } = props
  const [order, setOrder] = useState("size")
  const [tab, setTab] = useState("all")
  const { me } = state,
    free = remaining(me)
  const all = state.entries.filter((e) => e.ownerId === me.id && charging(e.status))
  const items = all
    .filter(
      (e) =>
        tab === "all" ||
        (tab === "stored"
          ? ["ready", "removal"].includes(e.status)
          : !["ready", "removal"].includes(e.status)),
    )
    .sort((a, b) =>
      order === "size"
        ? cost(b) - cost(a)
        : order === "oldest"
          ? a.created - b.created
          : b.created - a.created,
    )
  const canRelease = all.filter((e) => e.status === "pending").reduce((n, e) => n + cost(e), 0)
  return (
    <section className="inside container-in narrow">
      <PageHead title="My storage">Only your own titles count toward this limit.</PageHead>
      {state.library && (
        <button className="library-storage" onClick={() => go("library")}>
          <HardDrive size={21} />
          <span>
            <strong>Library · {describeSize(state.library.bytes, true)}</strong>
            <small>
              {state.library.movies} movies · {state.library.shows} shows · Shared titles use no personal
              space.
            </small>
          </span>
          <span>
            Browse library <ArrowUpRight size={17} />
          </span>
        </button>
      )}
      <div className="quota-block">
        <div className="between">
          <h2>
            {describeSize(Math.abs(free))} {free < 0 ? "over limit" : "free"}
          </h2>
          <span>{describeSize(me.quota)} total</span>
        </div>
        <Meter person={me} />
        <div className="legend">
          <span>
            <i />
            {describeSize(me.used)} stored
          </span>
          <span>
            <i />
            {describeSize(me.reserved)} reserved
          </span>
        </div>
        {free < 0 && (
          <ErrorLine text="File sizes or upgrades have put you over quota. Free space before requesting more." />
        )}
        {canRelease > 0 && (
          <button className="tip" onClick={() => setTab("reserved")}>
            <Clock3 size={17} />
            Cancel pending requests to free up to {describeSize(canRelease)} immediately.
          </button>
        )}
        <MoreSpace me={me} mutate={props.mutate} />
      </div>
      <div className="storage-tools">
        <Filters value={tab} onChange={setTab} label="Storage type">
          <Filter value="all">All ({all.length})</Filter>
          <Filter value="stored">Stored</Filter>
          <Filter value="reserved">Reserved</Filter>
        </Filters>
        <div className="sort">
          <ArrowDownWideNarrow size={17} />
          <SelectField label="Sort titles" value={order} onChange={setOrder}>
            <option value="size">Largest first</option>
            <option value="oldest">Oldest first</option>
            <option value="recent">Newest first</option>
          </SelectField>
        </div>
      </div>
      {items.length ? (
        <EntryList entries={items} storage {...props} />
      ) : (
        <Empty
          icon={<HardDrive />}
          title="Nothing here yet"
          action={<Button onClick={() => go("discover")}>Find a title</Button>}
        >
          Your personal media and reservations will appear here.
        </Empty>
      )}
      <p className="explanation">
        {me.role === "admin" && !state.demo
          ? "Move to shared frees personal storage and keeps the file on disk. To reclaim disk space, remove the file in your media service and sync the library."
          : "Stored files count toward your limit until an admin verifies removal or moves the title to shared storage."}
      </p>
    </section>
  )
}
