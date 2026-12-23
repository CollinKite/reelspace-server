"use client"
import { useEffect, useState } from "react"
import {
  Archive,
  ListChecks,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  HardDrive,
  Search,
  UsersRound,
} from "lucide-react"
import { call, errorText, type Mutate, type Page } from "@/lib/client"
import {
  GB,
  charging,
  commitment,
  describeSize,
  remaining,
  unassigned,
  type LibraryTitle,
  type State,
  type Media,
} from "@/lib/model"
import { Art, Busy, Empty, ErrorLine, PageHead, SelectField } from "./common"
import { Filter, Filters } from "./filters"
import { SyncButton } from "./requests"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { Checkbox } from "./ui/checkbox"

type Props = { state: State; mutate: Mutate; go: (page: Page) => void }
const size = (bytes: number) => describeSize(bytes, true)
const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" })
export function LibraryView({ state, mutate, go, onOpen }: Props & { onOpen: (media: Media) => void }) {
  const [items, setItems] = useState<LibraryTitle[]>()
  const [filter, setFilter] = useState("all")
  const [order, setOrder] = useState("recent")
  const [query, setQuery] = useState("")
  const [error, setError] = useState("")
  const [retry, setRetry] = useState(0)
  const summary = state.library
  const server = state.server
  useEffect(() => {
    const ctrl = new AbortController()
    call("library", {}, ctrl.signal)
      .then(({ library }) => {
        if (ctrl.signal.aborted) return
        setItems(library || [])
        setError("")
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setError(errorText(e))
      })
    return () => ctrl.abort()
  }, [summary?.updated, retry])
  const term = query.trim().toLowerCase()
  const results = (items || []).filter(
    (t) =>
      (filter === "all" || t.media.kind === filter || (filter === "disk" && t.media.diskFormat)) &&
      [t.media.title, t.media.year, t.profileName || "", t.media.diskFormat || ""]
        .join(" ")
        .toLowerCase()
        .includes(term),
  )
  results.sort((a, b) => {
    if (order === "size") return b.bytes - a.bytes
    if (order === "title") return byName.compare(a.media.title, b.media.title)
    return b.added - a.added
  })
  return (
    <section className="inside container-in library-view">
      <PageHead title="Library" action={server && <SyncButton mutate={mutate} />}>
        {summary
          ? summary.movies + " movies · " + summary.shows + " shows · " + size(summary.bytes)
          : state.serverName}
      </PageHead>
      {summary && server?.volume && (
        <button className="library-storage" onClick={() => go("server")}>
          <HardDrive size={21} />
          <span>
            <strong>{size(server.volume.free)} free on the drive</strong>
            <small>
              {size(server.safetyGB * GB)} kept in reserve · {size(Math.abs(unassigned(server)))}{" "}
              {unassigned(server) < 0 ? "over budget" : "unassigned"}
            </small>
          </span>
          <span>
            Storage settings <ChevronRight size={17} />
          </span>
        </button>
      )}
      {summary && (
        <div className="library-review-links">
          {server && (
            <Button variant="secondary" onClick={() => go("cleanup")}>
              <ListChecks />
              Storage review
            </Button>
          )}
          <Button variant="ghost" onClick={() => go("archive")}>
            <Archive />
            Removed titles
          </Button>
        </div>
      )}
      <div className="library-tools">
        <Filters value={filter} onChange={setFilter} label="Library type">
          <Filter value="all">All</Filter>
          <Filter value="movie">Movies</Filter>
          <Filter value="tv">TV shows</Filter>
          {!!summary?.diskOnly && <Filter value="disk">On disk only</Filter>}
        </Filters>
        <label className="library-search">
          <Search size={17} />
          <Input
            type="search"
            maxLength={100}
            aria-label="Search library"
            placeholder="Search library"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <label className="sort-library">
          <select aria-label="Sort library" value={order} onChange={(e) => setOrder(e.target.value)}>
            <option value="recent">Recently added</option>
            <option value="size">Largest first</option>
            <option value="title">Title A–Z</option>
          </select>
          <ChevronDown size={16} />
        </label>
      </div>
      <p role="status" className="library-total">
        {items &&
          results.length +
            " " +
            (results.length === 1 ? "title" : "titles") +
            " · " +
            size(results.reduce((n, t) => n + t.bytes, 0))}
      </p>
      {error && (
        <div className="actions">
          <ErrorLine text={error} />
          <Button variant="outline" onClick={() => setRetry((r) => r + 1)}>
            Try again
          </Button>
        </div>
      )}
      {!items && !error ? (
        <Busy label="Opening the library" />
      ) : items && !results.length ? (
        <Empty
          title={items.length ? "No matching titles" : "No titles yet"}
          action={
            items.length ? (
              <Button
                variant="secondary"
                onClick={() => {
                  setQuery("")
                  setFilter("all")
                }}
              >
                Clear filters
              </Button>
            ) : (
              <Button onClick={() => go("discover")}>Discover titles</Button>
            )
          }
        >
          {items.length
            ? "Try a different title, year or quality profile."
            : "This view shows the movies and shows stored on the server."}
        </Empty>
      ) : (
        <div className="media-grid library-grid">
          {results.map(({ media, bytes, seasons }, i) => (
            <button className="poster" key={media.id} onClick={() => onOpen(media)}>
              <span className="poster-frame">
                <Art media={media} eager={i < 8} />
                <span className="poster-bytes">{describeSize(bytes)}</span>
              </span>
              <strong>{media.title}</strong>
              <span className="poster-meta">
                {media.year || "—"} ·{" "}
                {media.diskFormat
                  ? media.diskFormat + " on disk"
                  : media.kind === "movie"
                    ? "Movie"
                    : seasons.length + (seasons.length === 1 ? " season" : " seasons")}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  )
}

export function StoredDetails({ item, state, mutate }: { item: LibraryTitle; state: State; mutate: Mutate }) {
  const { media, seasons } = item
  const [open, setOpen] = useState(false)
  const [target, setTarget] = useState("")
  const [selection, setSelection] = useState<number[]>([])
  const [increase, setIncrease] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const people = state.users?.filter((p) => p.access === "active") || []
  const member = people.find((p) => p.id === target)
  const movie = media.kind === "movie"
  const held = state.entries.filter(
    (e) => e.media.id === media.id && (charging(e.status) || e.status === "shared"),
  )
  function owner(n: number) {
    const claim = held.find((e) => movie || e.seasons.includes(n))
    if (!claim) return
    if (claim.status === "shared") return "Shared"
    return state.users?.find((p) => p.id === claim.ownerId)?.name || "In your storage"
  }
  const choices = seasons.filter((s) => s.number > 0 && !owner(s.number) && s.bytes > 0)
  const selected = choices.filter((s) => selection.includes(s.number))
  const amount = movie ? item.bytes : selected.reduce((v, s) => v + s.bytes, 0)
  const needed = member ? Math.ceil((member.used + member.reserved + amount) / GB) : 0
  const exceeds = !!member && amount > remaining(member)
  const server = state.server
  const credit = server?.volume?.automatic
    ? amount
    : Math.min(amount, Math.max(0, (server?.volume?.limit || 0) - (server?.capacity || 0)))
  const tooLarge = !!(
    server &&
    member &&
    exceeds &&
    needed * GB - commitment(member) > Math.max(0, unassigned(server)) + credit
  )
  const canAssign = state.server && !item.linked && (movie ? !owner(0) : choices.length > 0)
  async function submit() {
    if (!member || !amount || busy || tooLarge || (exceeds && !increase)) return
    setBusy(true)
    setError("")
    try {
      await mutate(
        "assign",
        {
          id: media.id,
          person: member.id,
          revision: member.revision,
          bytes: amount,
          seasons: selected.map((s) => s.number),
          quota: exceeds ? needed : undefined,
        },
        "Assigned " + size(amount) + " to " + member.name,
      )
      setOpen(false)
      setTarget("")
      setIncrease(false)
      setSelection([])
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="stored-detail">
      <div className="stored-heading">
        <HardDrive size={18} />
        <div>
          <strong>{size(item.bytes)} on disk</strong>
          <p>
            {[
              item.files + " " + (item.files === 1 ? "file" : "files"),
              media.diskFormat,
              item.profileName || (state.server ? "Plex only" : undefined),
              movie && owner(0),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        {canAssign && (
          <Button
            disabled={busy}
            size="sm"
            variant="secondary"
            aria-expanded={open}
            onClick={() => {
              setOpen(!open)
              setError("")
              setIncrease(false)
              setSelection(choices.map((s) => s.number))
            }}
          >
            <UsersRound />
            {open ? "Cancel" : "Assign"}
          </Button>
        )}
      </div>
      {seasons.length > 0 && (
        <div className="stored-seasons">
          {seasons.map((s) => {
            const label = s.number ? "Season " + s.number : "Specials"
            const who = owner(s.number)
            const assignable = open && canAssign && choices.includes(s)
            return (
              <div key={s.number} className="stored-season">
                {assignable && (
                  <Checkbox
                    aria-label={"Assign " + label}
                    checked={selection.includes(s.number)}
                    disabled={busy}
                    onCheckedChange={(v) => {
                      setSelection(v ? [...selection, s.number] : selection.filter((n) => n !== s.number))
                      setIncrease(false)
                    }}
                  />
                )}
                <div>
                  <strong>{label}</strong>
                  <small>
                    {s.episodes}
                    {s.total && s.total > s.episodes ? " of " + s.total : ""}{" "}
                    {s.episodes === 1 && !s.total ? "episode" : "episodes"}
                    {who ? " · " + who : ""}
                  </small>
                </div>
                <span>{size(s.bytes)}</span>
              </div>
            )
          })}
        </div>
      )}
      {open && canAssign && (
        <div className="form assign-existing">
          <p>
            Charge the existing {size(amount)} to one member. Files stay where they are, and no download
            starts.
          </p>
          <SelectField
            label="Assign storage to"
            value={target}
            disabled={busy}
            onChange={(v) => {
              setTarget(v)
              setIncrease(false)
              setError("")
            }}
          >
            <option value="">Choose a member</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · {size(Math.max(0, remaining(p)))} free
              </option>
            ))}
          </SelectField>
          {tooLarge ? (
            <ErrorLine text="This increase would exceed the pool. Choose fewer seasons or review the limit in Server settings." />
          ) : (
            member &&
            (exceeds ? (
              <label className="raise-limit">
                <Checkbox
                  disabled={busy}
                  checked={increase}
                  onCheckedChange={(v) => setIncrease(v === true)}
                />
                <span>
                  Raise {member.name}’s limit from {size(member.quota)} to {needed} GB to fit this selection.
                </span>
              </label>
            ) : (
              <small>
                {size(remaining(member) - amount)} will remain in {member.name}’s storage.
              </small>
            ))
          )}
          <ErrorLine text={error} />
          <Button
            disabled={!member || busy || !amount || tooLarge || (exceeds && !increase)}
            onClick={submit}
          >
            <Check />
            {busy ? "Assigning…" : "Assign " + size(amount)}
          </Button>
        </div>
      )}
    </section>
  )
}

export function DriveOverview({ state, go }: { state: State; go: (p: Page) => void }) {
  const s = state.server
  const v = s?.volume
  const library = state.library
  if (!v || !s || !library) return null
  const other = Math.max(0, v.total - v.free - v.allocated)
  const parts = [
    { label: library.movies + " movies", bytes: library.movieBytes, color: "var(--iris)" },
    { label: library.shows + " TV shows", bytes: library.tvBytes, color: "#74bffa" },
    { label: "Other files and overhead", bytes: other, color: "#66677a" },
    { label: "Free on disk", bytes: v.free, color: "var(--mint)" },
  ]
  return (
    <section className="group-section drive-overview">
      <div className="between">
        <h2>Media drive</h2>
        <button className="link-button" onClick={() => go("library")}>
          Browse library <ArrowUpRight size={16} />
        </button>
      </div>
      <button className="link-button review-shortcut" onClick={() => go("cleanup")}>
        <ListChecks size={17} />
        Review storage and watch history
      </button>
      <p className="explanation">
        Movies and TV share one {size(v.total)} drive. Reelspace measured {library.files} media files.
      </p>
      <div className="disk-bar" aria-hidden="true">
        {parts.map((part) => (
          <span key={part.label} style={{ flex: part.bytes, backgroundColor: part.color }} />
        ))}
      </div>
      <dl className="drive-parts">
        {parts.map((p) => (
          <div key={p.label}>
            <dt>
              <i style={{ background: p.color }} />
              {p.label}
            </dt>
            <dd>{size(p.bytes)}</dd>
          </div>
        ))}
      </dl>
      <p className="hint">
        The {s.safetyGB} GB reserve
        {v.externalPending > 0
          ? " and " + size(v.externalPending) + " pending outside Reelspace"
          : ""} leaves {size(Math.max(0, v.free - s.safetyGB * GB - v.externalPending))} for new files.{" "}
        {v.credited > 0
          ? size(v.credited) + " already stored counts toward the pool."
          : "Existing shared files use no member quota."}
      </p>
      {(v.fragments > 0 || v.unmatched > 0 || v.missing > 0) && (
        <details className="drive-review">
          <summary>Storage to review</summary>
          {v.fragments > 0 && (
            <p>
              {size(v.fragments)} in possible incomplete copies beside larger files. Verify them on the server
              before any cleanup. These bytes still count as used.
            </p>
          )}
          {v.unmatched > 0 && <p>{size(v.unmatched)} of video files could not be matched to a title.</p>}
          {v.missing > 0 && <p>{v.missing} files in Plex could not be read from this drive.</p>}
        </details>
      )}
    </section>
  )
}
