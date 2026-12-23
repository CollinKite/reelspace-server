"use client"
import { useEffect, useRef, useState } from "react"
import {
  Archive as ArchiveIcon,
  ArrowLeft,
  ArrowUpRight,
  CalendarClock,
  ChartNoAxesColumn,
  Check,
  ChevronDown,
  Clock3,
  HardDrive,
  History,
  ListChecks,
  LockKeyhole,
  Search,
  ShieldCheck,
  Undo2,
} from "lucide-react"
import { call, errorText, type Mutate, type Page } from "@/lib/client"
import {
  describeSize,
  type Media,
  type Playback,
  type RemovedUnit,
  type ReviewReport,
  type ReviewRule,
  type ReviewUnit,
  type State,
} from "@/lib/model"
import { Art, Busy, Empty, ErrorLine, PageHead } from "./common"
import { Button } from "./ui/button"
import { Checkbox } from "./ui/checkbox"
import { Input } from "./ui/input"
import { Filters, Filter } from "./filters"
import { SyncButton } from "./requests"

type Props = { state: State; onOpen: (media: Media) => void; go: (p: Page) => void; mutate: Mutate }
const reasons: Record<ReviewUnit["reason"], string> = {
  eligible: "Ready for review",
  protected: "Protected",
  later: "Postponed",
  recent: "Recent activity",
  resume: "In progress",
  active: "Downloading",
  uncertain: "Check manually",
  requested: "Claimed",
  new: "Recently added",
  offline: "Sync needed",
}
const format = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", year: "numeric" })
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" })
const date = (n?: number) => (n ? format.format(n) : "Unknown")
const nameOf = (u: ReviewUnit | RemovedUnit) =>
  u.media.title + (u.season == null ? "" : u.season === 0 ? " · Specials" : " · Season " + u.season)
const since = (u: ReviewUnit | RemovedUnit) =>
  u.imported ? "Imported " + date(u.imported) : u.added ? "Added " + date(u.added) : "Date unknown"
const matches = (s: string, q: string) => s.toLocaleLowerCase().includes(q.trim().toLocaleLowerCase())
function episode(e: Playback) {
  return e.season == null ? "" : " · S" + e.season + (e.episode == null ? "" : " E" + e.episode)
}
function played(e: Playback) {
  return e.event === "resume"
    ? "In progress" + (e.percent ? " · " + e.percent + "%" : "")
    : e.event === "marked"
      ? "Marked watched"
      : "Watched"
}
function SearchField({
  label,
  query,
  change,
}: {
  label: string
  query: string
  change: (v: string) => void
}) {
  return (
    <label className="library-search">
      <Search size={17} />
      <Input
        type="search"
        value={query}
        onChange={(e) => change(e.target.value)}
        aria-label={label}
        placeholder={label === "Find a title" ? "Title" : label}
      />
    </label>
  )
}
function PlayLog({ events, compact = false }: { events: Playback[]; compact?: boolean }) {
  const [limit, setLimit] = useState(compact ? 5 : 40)
  return (
    <div className={"review-log" + (compact ? " compact-log" : "")}>
      {events.slice(0, limit).map((event, i) => (
        <div className="log-line" key={i}>
          <div>
            <strong>
              {compact ? event.name : event.title}
              {episode(event)}
            </strong>
            <span>
              {!compact && event.name + " · "}
              {played(event)}
            </span>
          </div>
          <time>
            {date(event.at)} <span>{event.at ? clock.format(event.at) : ""}</span>
          </time>
        </div>
      ))}
      {events.length > limit && (
        <Button type="button" variant="secondary" onClick={() => setLimit((n) => n + 40)}>
          Show more history
        </Button>
      )}
    </div>
  )
}
function ReviewItem({
  unit,
  events,
  checked,
  toggle,
  protect,
  disabled,
  historyAvailable,
}: {
  unit: ReviewUnit
  events: Playback[]
  checked: boolean
  toggle: () => void
  protect: (v: ReviewRule) => void
  disabled: boolean
  historyAvailable: boolean
}) {
  const [open, setOpen] = useState(false)
  const title = nameOf(unit)
  const held = unit.reason === "protected" || unit.reason === "later"
  const last =
    unit.reason === "later"
      ? "Review " + date(unit.reviewAfter)
      : unit.inProgress
        ? "In progress"
        : unit.lastPlayed
          ? "Last watched " + date(unit.lastPlayed)
          : unit.lastActivity
            ? "Last activity " + date(unit.lastActivity)
            : historyAvailable
              ? "No recorded plays"
              : "History unavailable"
  const plex = unit.media.plexUrl
  return (
    <article className={"review-item" + (checked ? " picked" : "")} aria-label={title}>
      <div className="review-main">
        <button className="review-details" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <Art media={unit.media} />
          <span className="review-copy">
            <strong>{title}</strong>
            <span>{since(unit)}</span>
            <span>{last}</span>
          </span>
          <span className="review-weight">
            <strong>{describeSize(unit.bytes, true)}</strong>
            <span className={"review-status reason-" + unit.reason}>{reasons[unit.reason]}</span>
          </span>
          <ChevronDown size={18} className={open ? "opened" : ""} />
        </button>
        {unit.reason === "eligible" && (
          <Checkbox
            aria-label={"Include " + title + " in estimate"}
            checked={checked}
            onCheckedChange={toggle}
          />
        )}
      </div>
      {open && (
        <div className="review-expanded">
          <div className="review-meta">
            <span>
              {unit.files} {unit.files === 1 ? "file" : "files"} · {unit.profileName || "Plex only"}
            </span>
            <span>
              {unit.imported
                ? unit.media.kind === "tv"
                  ? "Last episode imported in Sonarr"
                  : "Imported in Radarr"
                : "Added to Plex"}{" "}
              · {date(unit.imported || unit.added)}
            </span>
            {unit.reviewAt && ["new", "recent"].includes(unit.reason) && (
              <span>Review from {date(unit.reviewAt)}</span>
            )}
          </div>
          <div className="review-controls">
            {held ? (
              <Button disabled={disabled} variant="secondary" onClick={() => protect("clear")}>
                <Undo2 />
                {unit.protected ? "Remove protection" : "Review now"}
              </Button>
            ) : (
              <>
                <Button disabled={disabled} variant="secondary" onClick={() => protect("keep")}>
                  <ShieldCheck />
                  Protect
                </Button>
                <Button disabled={disabled} variant="secondary" onClick={() => protect("later")}>
                  <CalendarClock />
                  Review in 30 days
                </Button>
              </>
            )}
            {plex && (
              <Button variant="ghost" asChild>
                <a href={plex} target="_blank" rel="noreferrer">
                  Open in Plex
                  <ArrowUpRight />
                </a>
              </Button>
            )}
          </div>
          {historyAvailable && (
            <h2>
              {unit.viewers} {unit.viewers === 1 ? "viewer" : "viewers"} · {unit.plays}{" "}
              {unit.plays === 1 ? "play" : "plays"}
            </h2>
          )}
          {events.length > 0 && <PlayLog events={events} compact />}
        </div>
      )}
    </article>
  )
}

export function Cleanup({ state, go, mutate }: Props) {
  const [report, setReport] = useState<ReviewReport>()
  const [term, setTerm] = useState("")
  const [person, setPerson] = useState("")
  const [activity, setActivity] = useState("")
  const [focus, setFocus] = useState(() => (window.location.hash === "#cleanup/played" ? "played" : "all"))
  const [selected, setSelected] = useState<string[]>([])
  const [tab, setTab] = useState(() => (window.location.hash === "#cleanup/history" ? "history" : "review"))
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState("")
  const [retry, setRetry] = useState(0)
  const sequence = useRef(0)
  useEffect(() => {
    const ctrl = new AbortController()
    const request = ++sequence.current
    call("review", {}, ctrl.signal)
      .then((data) => {
        if (request !== sequence.current || ctrl.signal.aborted) return
        setReport(data.review)
        setIssue("")
      })
      .catch((e) => {
        if (!ctrl.signal.aborted && request === sequence.current) {
          setIssue(errorText(e))
          setReport(undefined)
        }
      })
    return () => ctrl.abort()
  }, [state.library?.updated, retry])
  async function protect(unit: ReviewUnit, rule: ReviewRule) {
    if (busy) return
    setBusy(true)
    sequence.current++
    try {
      const data = await mutate(
        "protection",
        { id: unit.id, revision: unit.revision, rule },
        rule === "keep"
          ? "Protected from cleanup"
          : rule === "later"
            ? "Postponed for 30 days"
            : "Review updated",
      )
      setReport(data.review)
      setIssue("")
      setSelected((values) => values.filter((id) => id !== unit.id))
    } catch (e) {
      setIssue(errorText(e))
      setRetry((v) => v + 1)
    } finally {
      setBusy(false)
    }
  }
  function historyRoute(view: string, filter: string) {
    const hash =
      view === "history"
        ? "#cleanup/history"
        : view === "review" && filter === "played"
          ? "#cleanup/played"
          : "#cleanup"
    window.history.replaceState(window.history.state, "", "/" + hash)
  }
  const units = report?.units ?? []
  const eligible = units.filter((u) => u.reason === "eligible")
  const watched = report?.events ?? []
  const history = tab === "history"
  const events = watched.filter(
    (e) =>
      (!person || e.name === person) &&
      (!activity || e.event === activity) &&
      matches(e.title + " " + e.name + episode(e), term),
  )
  const names = Array.from(new Set(watched.map((e) => e.name))).sort()
  const matchesTab = (u: ReviewUnit) =>
    tab === "all" ||
    (tab === "review" && u.reason === "eligible") ||
    (tab === "protected" && ["protected", "later"].includes(u.reason))
  const focusMatch = (u: ReviewUnit) => {
    if (tab !== "review" || focus === "all") return true
    if (focus === "played")
      return (
        u.media.kind === "movie" &&
        !!u.plays &&
        Math.max(u.imported ?? 0, u.added, u.lastActivity ?? 0) <= (report?.synced ?? 0) - 90 * 86400000
      )
    if (focus === "unplayed") return !u.plays
    return u.media.kind === focus
  }
  const filtered = units.filter((u) => matchesTab(u) && focusMatch(u) && matches(nameOf(u), term))
  const picked = eligible.filter((u) => selected.includes(u.id))
  const bytes = picked.reduce((n, u) => n + u.bytes, 0)
  const byUnit = new Map<string, Playback[]>()
  for (const event of watched) {
    const id = event.mediaId + "-" + (event.season ?? 0)
    if (!byUnit.has(id)) byUnit.set(id, [])
    byUnit.get(id)!.push(event)
  }
  return (
    <section className="inside container-in review-page">
      <div className="review-bar">
        <button className="link-button review-back" onClick={() => go("library")}>
          <ArrowLeft size={16} />
          Library
        </button>
        <SyncButton mutate={mutate} />
      </div>
      <PageHead
        title={history ? "Watch history" : "Storage review"}
        action={
          <button className="link-button history-archive" onClick={() => go("archive")}>
            <ArchiveIcon size={16} />
            Removed titles
          </button>
        }
      />
      {issue && (
        <div>
          <ErrorLine text={issue} />
          <Button variant="secondary" onClick={() => setRetry((n) => n + 1)}>
            Try again
          </Button>
        </div>
      )}
      {!report && !issue && <Busy label="Checking watch history" />}
      {report && (
        <>
          {!history && (
            <>
              <div className="review-summary">
                <div>
                  <span>
                    <HardDrive />
                    Free on disk
                  </span>
                  <strong>{describeSize(report.free, true)}</strong>
                </div>
                <div>
                  <span>
                    <ListChecks />
                    To review
                  </span>
                  <strong>
                    {eligible.length} {eligible.length === 1 ? "item" : "items"}
                  </strong>
                </div>
                <div>
                  <span>
                    <ChartNoAxesColumn />
                    Could free
                  </span>
                  <strong>{describeSize(eligible.reduce((n, u) => n + u.bytes, 0))}</strong>
                </div>
              </div>
              <details className="review-help review-rules">
                <summary>{report.days}-day review · No automatic deletion</summary>
                {focus === "played" && tab === "review" && (
                  <p>
                    Played movies need at least one recorded play and 90 days since their last activity or
                    import.
                  </p>
                )}
                <p>
                  New imports or activity restart the clock. Claimed, in-progress and protected titles stay
                  off the list. Check each title before removing it in Plex.
                </p>
              </details>
            </>
          )}
          {(!report.historyAvailable || report.truncated || (!history && !report.driveAvailable)) && (
            <ErrorLine
              text={
                history
                  ? !report.historyAvailable
                    ? "Plex history is unavailable. Sync the library to retry."
                    : "Only recent Plex history is available."
                  : !report.driveAvailable
                    ? "Check the media drive and sync again. Suggestions are paused."
                    : report.truncated
                      ? "Only recent history is available. Suggestions are paused."
                      : "Plex history is unavailable. Suggestions are paused."
              }
            />
          )}
          <div
            className={
              "library-tools" + (history ? " history-tools" : tab === "review" ? " review-tools" : "")
            }
          >
            <Filters
              label="Storage review sections"
              value={tab}
              onChange={(v) => {
                setTab(v)
                historyRoute(v, focus)
                setTerm("")
                setPerson("")
                setActivity("")
              }}
            >
              <Filter value="review">To review</Filter>
              <Filter value="all">All files</Filter>
              <Filter value="protected">Protected</Filter>
              <Filter value="history">Watch history</Filter>
            </Filters>
            <SearchField
              query={term}
              label={history ? "Find a viewer or title" : "Find a title"}
              change={setTerm}
            />
            {tab === "review" && (
              <label className="sort-library">
                <select
                  aria-label="Filter files to review"
                  value={focus}
                  onChange={(e) => {
                    setFocus(e.target.value)
                    historyRoute(tab, e.target.value)
                  }}
                >
                  <option value="all">All candidates</option>
                  <option value="played">Played movies · 90+ days</option>
                  <option value="unplayed">No recorded plays</option>
                  <option value="movie">Movies</option>
                  <option value="tv">TV seasons</option>
                </select>
                <ChevronDown size={15} />
              </label>
            )}
            {history && (
              <>
                <label className="sort-library">
                  <select
                    aria-label="Select viewer"
                    value={person}
                    onChange={(e) => setPerson(e.target.value)}
                  >
                    <option value="">All viewers</option>
                    {names.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                  <ChevronDown size={15} />
                </label>

                <label className="sort-library">
                  <select
                    aria-label="Filter activity"
                    value={activity}
                    onChange={(e) => setActivity(e.target.value)}
                  >
                    <option value="">All activity</option>
                    <option value="watched">Plays</option>
                    <option value="resume">In progress</option>
                    <option value="marked">Marked watched</option>
                  </select>
                  <ChevronDown size={15} />
                </label>
              </>
            )}
          </div>
          {history ? (
            <>
              <p className="review-help review-count">
                <LockKeyhole />
                {events.length} {events.length === 1 ? "record" : "records"} · Only admins can see who
                watched.
              </p>
              {events.length ? (
                <PlayLog key={JSON.stringify([person, activity, term])} events={events} />
              ) : (
                <Empty
                  title={report.historyAvailable ? "No matching history" : "History unavailable"}
                  icon={<History />}
                />
              )}
            </>
          ) : (
            <>
              {(tab === "review" || tab === "all") && (
                <div className="review-estimate" role="status">
                  <span>
                    <Check />
                    {picked.length
                      ? picked.length + " selected · " + describeSize(bytes, true)
                      : "Select files to preview savings"}
                  </span>
                  {picked.length > 0 && (
                    <>
                      <strong>Up to {describeSize(report.free + bytes, true)} free</strong>
                      <button type="button" className="link-button" onClick={() => setSelected([])}>
                        Clear
                      </button>
                    </>
                  )}
                </div>
              )}
              {tab === "review" && (focus !== "all" || term) && (
                <p className="review-help review-count">
                  {filtered.length} {filtered.length === 1 ? "result" : "results"} · Up to{" "}
                  {describeSize(
                    filtered.reduce((n, u) => n + u.bytes, 0),
                    true,
                  )}
                  {focus === "played" ? " · Idle 90+ days" : ""}
                </p>
              )}
              {tab !== "review" && (
                <p className="review-help review-count">
                  <Clock3 />
                  {filtered.length} {filtered.length === 1 ? "result" : "results"} · Largest first within each
                  group
                </p>
              )}
              {filtered.length ? (
                <div className="review-list">
                  {filtered.map((u) => (
                    <ReviewItem
                      key={u.id}
                      unit={u}
                      events={byUnit.get(u.id) ?? []}
                      historyAvailable={report.historyAvailable}
                      disabled={busy}
                      checked={selected.includes(u.id)}
                      toggle={() =>
                        setSelected((list) =>
                          list.includes(u.id) ? list.filter((id) => id !== u.id) : [...list, u.id],
                        )
                      }
                      protect={(rule) => protect(u, rule)}
                    />
                  ))}
                </div>
              ) : (
                <Empty
                  title={
                    term || (tab === "review" && focus !== "all")
                      ? "No matching titles"
                      : tab === "review"
                        ? "Nothing needs review"
                        : tab === "protected"
                          ? "Nothing protected yet"
                          : "No files to display"
                  }
                  icon={<ShieldCheck />}
                  action={
                    tab !== "all" ? (
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setTab("all")
                          setTerm("")
                        }}
                      >
                        See all files
                      </Button>
                    ) : undefined
                  }
                />
              )}
            </>
          )}
        </>
      )}
    </section>
  )
}

export function Archive({ state, go, onOpen }: Props) {
  const [items, setItems] = useState<RemovedUnit[]>()
  const [error, setError] = useState("")
  const [term, setTerm] = useState("")
  useEffect(() => {
    const ctrl = new AbortController()
    call("archive", {}, ctrl.signal)
      .then((response) => {
        if (!ctrl.signal.aborted) setItems(response.archive ?? [])
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(errorText(e))
      })
    return () => ctrl.abort()
  }, [state.library?.updated])
  const results = items?.filter((t) => matches(nameOf(t), term))
  return (
    <section className="inside container-in review-page">
      <button className="link-button review-back" onClick={() => go("library")}>
        <ArrowLeft size={16} />
        Library
      </button>
      <PageHead title="Removed titles">
        A record of past movies and seasons. Open a title to check availability and request it again.
      </PageHead>
      {error ? (
        <ErrorLine text={error} />
      ) : !items ? (
        <Busy label="Opening removed titles" />
      ) : items.length === 0 ? (
        <Empty icon={<ArchiveIcon />} title="No removals recorded">
          A title appears here after two library checks confirm it’s gone.
        </Empty>
      ) : (
        <>
          <div className="library-tools">
            <SearchField query={term} label="Search removed titles" change={setTerm} />
          </div>
          <div className="review-list past-list">
            {results?.map((u) => (
              <button
                key={u.id}
                className="review-details"
                onClick={() => onOpen({ ...u.media, suggestedSeason: u.season })}
              >
                <Art media={u.media} />
                <span className="review-copy">
                  <strong>{nameOf(u)}</strong>
                  {(!u.legacy || u.imported) && <span>{since(u)}</span>}
                  <span>Removed {date(u.removed)}</span>
                  {u.legacy && (
                    <span>Earlier {u.media.kind === "movie" ? "Radarr" : "Sonarr"} record · Admin only</span>
                  )}
                </span>
                <span className="review-weight">
                  <strong>
                    {u.legacy ? "≈ " : ""}
                    {describeSize(u.bytes, true)}
                  </strong>
                  <span className="review-status">Check availability</span>
                </span>
                <ArrowUpRight size={18} />
              </button>
            ))}
          </div>
          {!results?.length && <Empty title="No matching titles" />}
        </>
      )}
    </section>
  )
}
