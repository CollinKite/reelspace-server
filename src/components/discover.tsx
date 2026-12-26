"use client"
import { useEffect, useRef, useState } from "react"
import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock3,
  CircleCheck,
  Info,
  Plus,
  Search,
  Star,
  Clapperboard,
  Film,
  Tv,
  ArrowUpRight,
} from "lucide-react"
import { Button } from "./ui/button"
import { deliveryLabel } from "./delivery"
import { Filters, Filter } from "./filters"
import { Checkbox } from "./ui/checkbox"
import { StoredDetails } from "./library"
import {
  Art,
  Artwork,
  Availability,
  Busy,
  Empty,
  ErrorLine,
  Modal,
  PageHead,
  SaveButton,
  SelectField,
  StatusTag,
  titleStatus,
} from "./common"
import {
  charging,
  GB,
  commitment,
  unassigned,
  describeSize,
  describeTime,
  estimate,
  profileOf,
  remaining,
  statusFor,
  freeSeasons,
  seasonState,
  type Catalog,
  type Media,
  type State,
  type LibraryTitle,
  namesForSeasons,
} from "@/lib/model"
import { ApiError, call, errorText, type Mutate, type Page } from "@/lib/client"

type Open = (media: Media) => void
function Facts({ media }: { media: Media }) {
  const runtime =
    media.kind === "tv"
      ? media.seasons?.length
        ? media.seasons.length + (media.seasons.length === 1 ? " season" : " seasons")
        : "TV series"
      : describeTime(media.runtime)
  return (
    <div className="facts">
      {!!media.rating && (
        <span className="score">
          <Star size={16} fill="currentColor" />
          {media.rating.toFixed(1)}
        </span>
      )}
      {!!media.year && <span>{media.year}</span>}
      {media.certification && <span className="cert">{media.certification}</span>}
      {runtime && <span>{runtime}</span>}
      {media.genres.length > 0 && <span>{media.genres.slice(0, 2).join(", ")}</span>}
    </div>
  )
}
function Hero({
  items,
  onOpen,
  state,
  mutate,
}: {
  items: Media[]
  onOpen: Open
  state: State
  mutate: Mutate
}) {
  const [index, setIndex] = useState(0)
  const [failed, setFailed] = useState("")
  const touch = useRef<number | null>(null)
  const media = items[index] || items[0]
  if (!media) return null
  const move = (delta: number) => setIndex((i) => (i + delta + items.length) % items.length)
  const status = titleStatus(media, state)
  return (
    <section
      aria-label="Featured titles"
      aria-roledescription="carousel"
      className="hero"
      onTouchStart={(e) => {
        touch.current = e.touches[0]?.clientX ?? null
      }}
      onTouchEnd={(e) => {
        if (touch.current !== null && Math.abs(e.changedTouches[0].clientX - touch.current) > 65)
          move(e.changedTouches[0].clientX < touch.current ? 1 : -1)
        touch.current = null
      }}
    >
      <div className="hero-art">
        {media.backdrop && failed !== media.id ? (
          <Artwork
            key={media.id}
            src={media.backdrop}
            fetchPriority="high"
            onError={() => setFailed(media.id)}
          />
        ) : (
          <img src="/art/orbit-wide.jpg" alt="" />
        )}
      </div>
      <div className="hero-inner container-in">
        <div className="feature-copy" aria-live="polite">
          <div className="feature-tag">
            <Clapperboard size={16} />
            <span>Featured {media.kind === "movie" ? "movie" : "series"}</span>
          </div>
          <h1
            className={media.title.length > 29 ? "long-title" : media.title.length > 18 ? "medium-title" : ""}
          >
            {media.title}
          </h1>
          <Facts media={media} />
          <p>{media.synopsis}</p>
          <div className="hero-actions">
            <Button className="primary-action" onClick={() => onOpen(media)}>
              {status === "Available" ? <Check /> : status ? <Clock3 /> : <Plus />}
              {status || "Request"}
            </Button>
            <Button className="glass" variant="secondary" onClick={() => onOpen(media)}>
              <Info />
              Details
            </Button>
            <SaveButton media={media} state={state} mutate={mutate} compact />
          </div>
        </div>
        {items.length > 1 && (
          <div className="feature-nav">
            <div className="pips">
              {items.map((item, i) => (
                <button
                  key={item.id}
                  onClick={() => setIndex(i)}
                  aria-label={"Feature " + item.title}
                  aria-current={index === i ? "true" : undefined}
                />
              ))}
            </div>
            <button className="hero-arrow" onClick={() => move(-1)} aria-label="Previous feature">
              <ChevronLeft />
            </button>
            <button className="hero-arrow" onClick={() => move(1)} aria-label="Next feature">
              <ChevronRight />
            </button>
          </div>
        )}
      </div>
    </section>
  )
}
function Poster({
  media,
  state,
  onOpen,
  eager,
}: {
  media: Media
  state: State
  onOpen: Open
  eager?: boolean
}) {
  const status = titleStatus(media, state)
  return (
    <button onClick={() => onOpen(media)} className="poster">
      <span className="poster-frame">
        <Art media={media} eager={eager} />
        <Availability media={media} state={state} />
        {!status && (
          <span className="poster-add">
            <Plus size={19} />
          </span>
        )}
      </span>
      <strong>{media.title}</strong>
      <span className="poster-meta">
        {media.year || (media.catalogMissing === true ? "Details unavailable" : "Upcoming")}
        {media.genres[0] && (
          <>
            <span>·</span>
            {media.genres[0]}
          </>
        )}
        {!!media.rating && (
          <span className="mini-score">
            <Star fill="currentColor" size={12} />
            {media.rating.toFixed(1)}
          </span>
        )}
      </span>
    </button>
  )
}
export function Grid({ items, onOpen, state }: { items: Media[]; onOpen: Open; state: State }) {
  return (
    <div className="media-grid">
      {items.map((m) => (
        <Poster key={m.id} media={m} state={state} onOpen={onOpen} />
      ))}
    </div>
  )
}
function Row({
  title,
  items: complete,
  state,
  onOpen,
  first = false,
  viewAll,
  streaming,
}: {
  title: string
  items: Media[]
  onOpen: Open
  state: State
  first?: boolean
  viewAll?: () => void
  streaming?: Catalog["streaming"]
}) {
  const [service, setService] = useState("All")
  const picked = streaming?.find((s) => s.name === service)
  const items = picked ? picked.ids.flatMap((id) => complete.find((m) => m.id === id) ?? []) : complete
  const scroll = useRef<HTMLDivElement>(null)
  const [edges, setEdges] = useState({ left: true, right: false })
  const [all, setAll] = useState(false)
  function update() {
    const el = scroll.current
    if (el)
      setEdges({ left: el.scrollLeft <= 1, right: el.scrollWidth - el.clientWidth - el.scrollLeft <= 2 })
  }
  useEffect(() => {
    const el = scroll.current
    if (!el) return
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [items, all])
  const move = (dir: number) =>
    scroll.current?.scrollBy({
      left: dir * scroll.current.clientWidth * 0.82,
      behavior: window.matchMedia("(prefers-reduced-motion:reduce)").matches ? "instant" : "smooth",
    })
  if (!items.length) return null
  return (
    <section className="shelf container-in" aria-label={title}>
      <div className="shelf-heading">
        <h2>{title}</h2>
        <div className="row-nav">
          <button className="view-all" onClick={viewAll || (() => setAll(!all))}>
            {viewAll ? "Browse library" : all ? "Show less" : "View all"}
          </button>
          {!all && !(edges.left && edges.right) && (
            <>
              <button
                aria-label={"Previous " + title.toLowerCase()}
                disabled={edges.left}
                onClick={() => move(-1)}
              >
                <ArrowLeft />
              </button>
              <button
                aria-label={"Next " + title.toLowerCase()}
                disabled={edges.right}
                onClick={() => move(1)}
              >
                <ArrowRight />
              </button>
            </>
          )}
        </div>
      </div>
      {!!streaming?.length && (
        <div className="streaming-select">
          <Filters
            label="US streaming service"
            value={picked?.name ?? "All"}
            onChange={(v) => {
              setService(v)
              scroll.current?.scrollTo({ left: 0 })
            }}
          >
            <Filter value="All">All</Filter>
            {streaming.map((s) => (
              <Filter key={s.name} value={s.name}>
                {s.name}
              </Filter>
            ))}
          </Filters>
        </div>
      )}
      {all ? (
        <Grid items={items} state={state} onOpen={onOpen} />
      ) : (
        <div className="shelf-scroll" ref={scroll} onScroll={update}>
          {items.map((media, i) => (
            <Poster key={media.id} media={media} onOpen={onOpen} state={state} eager={first && i < 8} />
          ))}
        </div>
      )}
      {!!streaming?.length && (
        <p className="streaming-source">
          US subscription availability by{" "}
          <a href="https://www.justwatch.com/us" target="_blank" rel="noopener noreferrer">
            JustWatch
          </a>{" "}
          · Popularity by TMDB
        </p>
      )}
    </section>
  )
}
export function Discover({
  catalog,
  onOpen,
  state,
  mutate,
  go,
}: {
  catalog: Catalog
  onOpen: Open
  state: State
  mutate: Mutate
  go: (page: Page) => void
}) {
  return (
    <div className="discover">
      <Hero items={catalog.features} onOpen={onOpen} state={state} mutate={mutate} />
      <div className="shelves">
        {!!catalog.library?.length && (
          <Row
            title="Recently added"
            items={catalog.library}
            state={state}
            onOpen={onOpen}
            first
            viewAll={() => go("library")}
          />
        )}
        <Row title="Trending movies" items={catalog.movies} state={state} onOpen={onOpen} first />
        <Row
          title={catalog.streaming?.length ? "Popular US shows" : "Popular TV shows"}
          streaming={catalog.streaming}
          items={catalog.shows}
          state={state}
          onOpen={onOpen}
        />
        {state.saved.length > 0 && (
          <Row title="Saved for later" items={state.saved} state={state} onOpen={onOpen} />
        )}
      </div>
    </div>
  )
}

export function SearchPage({
  query,
  state,
  onOpen,
  saved = false,
  go,
}: {
  query: string
  state: State
  onOpen: Open
  saved?: boolean
  go: (p: Page) => void
}) {
  const [tab, setTab] = useState("all")
  const [batch, setBatch] = useState<{
    query: string
    items: Media[]
    page: number
    more: boolean
    error?: string
  }>({ query: "", items: [], page: 0, more: false })
  const [loadingMore, setMore] = useState(false)
  const q = query.trim()
  useEffect(() => {
    if (saved || !q) return
    const ctrl = new AbortController()
    const timer = window.setTimeout(async () => {
      try {
        const { results = [] } = await call("search", { query: q }, ctrl.signal)
        if (!ctrl.signal.aborted)
          setBatch({ query: q, items: results, more: results.length > 0 && !state.demo, page: 1 })
      } catch (e) {
        if (!ctrl.signal.aborted) setBatch({ query: q, items: [], more: false, page: 0, error: errorText(e) })
      }
    }, 250)
    return () => {
      window.clearTimeout(timer)
      ctrl.abort()
    }
  }, [q, saved, state.demo])
  const waiting = !saved && batch.query !== q && !!q
  const list = (saved ? state.saved : batch.items).filter((m) => tab === "all" || m.kind === tab)
  const more = async () => {
    setMore(true)
    try {
      const { results = [] } = await call("search", { query: q, page: batch.page + 1 })
      setBatch((b) =>
        b.query === q
          ? {
              query: q,
              items: [...b.items, ...results.filter((i) => !b.items.some((m) => m.id === i.id))],
              page: b.page + 1,
              more: results.length > 0 && b.page < 99,
            }
          : b,
      )
    } catch (e) {
      setBatch((b) => ({ ...b, error: errorText(e) }))
    } finally {
      setMore(false)
    }
  }
  return (
    <section className="container-in inside">
      <PageHead title={saved ? "Saved for later" : q ? "Results for “" + q + "”" : "Search"}>
        {saved ? "Bookmarks don’t count toward your storage." : null}
      </PageHead>
      <Filters value={tab} onChange={setTab} label="Filter titles">
        <Filter value="all">All</Filter>
        <Filter value="movie">
          <Film /> Movies
        </Filter>
        <Filter value="tv">
          <Tv /> TV shows
        </Filter>
      </Filters>
      {waiting ? (
        <Busy label="Searching" />
      ) : !q && !saved ? (
        <Empty title="Find a title" icon={<Search />}>
          Search for a movie or TV show by name.
        </Empty>
      ) : (
        <>
          {batch.error && !saved ? <ErrorLine text={batch.error} /> : null}
          {list.length ? (
            <Grid items={list} state={state} onOpen={onOpen} />
          ) : (
            <Empty
              title={saved ? "Nothing saved here yet" : "No matching titles"}
              icon={saved ? <Bookmark /> : <Search />}
              action={saved ? <Button onClick={() => go("discover")}>Discover titles</Button> : undefined}
            >
              {saved
                ? "Use the bookmark on a title to come back to it."
                : "Try another title or change the filter."}
            </Empty>
          )}
          {!saved && batch.more && (
            <Button className="load-more" disabled={loadingMore} variant="secondary" onClick={more}>
              {loadingMore ? "Loading…" : "Load more"}
            </Button>
          )}
        </>
      )}
    </section>
  )
}

export function MediaDialog({
  media: initial,
  state,
  mutate,
  close,
  go,
}: {
  media: Media
  state: State
  mutate: Mutate
  close: () => void
  go: (p: Page, entryId?: string) => void
}) {
  const [media, setMedia] = useState(initial)
  const [stored, setStored] = useState<LibraryTitle>()
  const [loading, setLoading] = useState(!state.demo)
  const [failure, setFailure] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [collision, setCollision] = useState(false)
  const [intent, setSelected] = useState<number[]>(() =>
    freeSeasons(initial, state)
      .slice(0, 1)
      .map((s) => s.number),
  )
  const [attempt, setAttempt] = useState(0)
  const initialState = useRef(state)
  useEffect(() => {
    if (state.demo) return
    const ctrl = new AbortController()
    call("details", { id: initial.id }, ctrl.signal)
      .then(({ media: m, stored }) => {
        if (!m || ctrl.signal.aborted) return
        setMedia(m)
        setStored(stored)
        const open = freeSeasons(m, initialState.current)
        // A previously removed season may already have been reacquired.
        // Never substitute the first *different* season in that case.
        setSelected(
          initial.suggestedSeason != null
            ? open.filter((s) => s.number === initial.suggestedSeason).map((s) => s.number)
            : open.slice(0, 1).map((s) => s.number),
        )
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setFailure(errorText(e))
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false)
      })
    return () => ctrl.abort()
  }, [initial.id, initial.suggestedSeason, state.demo, attempt])
  const [override, setOverride] = useState<number>()
  const fixedProfile = media.recovery?.profileId || media.seriesProfile || state.seriesProfiles[media.id]
  const choice = state.me.role === "admin" ? fixedProfile || override : undefined
  const profile = choice
    ? state.profiles.find((p) => p.kind === media.kind && p.id === choice)
    : profileOf(state.profiles, state.me, media.kind)
  const conflict = !!fixedProfile && fixedProfile !== profile?.id
  const openSeasons = freeSeasons(media, state)
  const selected = intent.filter((n) => openSeasons.some((s) => s.number === n))
  const displaced = intent.filter((n) => !selected.includes(n))
  const changed = collision || displaced.length > 0
  const priorStatus = displaced.length === 1 ? seasonState(media, state, displaced[0]) : undefined
  const collisionTitle =
    media.kind === "movie"
      ? "This movie is already available or requested"
      : displaced.length === 1
        ? namesForSeasons(displaced) +
          (priorStatus === "requested" ? " was just requested" : " is already in the library")
        : displaced.length > 1
          ? namesForSeasons(displaced) + " are already available or requested"
          : "The season list changed"
  const size = profile ? estimate(media, profile, selected) : 0
  const free = remaining(state.me)
  const eligible = media.kind === "movie" || selected.length > 0
  const restored = selected.filter((n) => media.recovery?.seasons.includes(n))
  const reacquire = !!media.recovery && (media.kind === "movie" || restored.length > 0)
  const mixed = reacquire && restored.length !== selected.length
  const newLimit = Math.ceil((state.me.used + state.me.reserved + size) / GB)
  const extra = newLimit * GB - commitment(state.me)
  const pool = state.server ? unassigned(state.server) : 0
  const canRaise =
    state.me.role === "admin" &&
    !state.demo &&
    !!state.server?.volume &&
    eligible &&
    !mixed &&
    !!profile &&
    !conflict &&
    size > free &&
    size > 0 &&
    extra > 0 &&
    extra <= pool
  async function raiseLimit() {
    if (!canRaise || busy) return
    setBusy(true)
    setError("")
    const { id, access, role, revision, movieProfile, tvProfile } = state.me
    try {
      await mutate(
        "member",
        { id, access, role, revision, movieProfile, tvProfile, quota: newLimit },
        "Limit updated. Review your request before submitting.",
      )
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const choices = state.profiles
    .filter((p) => p.kind === media.kind)
    .map((option) => ({ ...option, size: estimate(media, option, selected) }))
  const alternative =
    state.me.role === "admin" && !fixedProfile && eligible && size > free
      ? choices.filter((p) => p.size > 0 && p.size <= free).sort((a, b) => b.rate - a.rate)[0]
      : undefined
  const status = media.kind === "tv" && openSeasons.length ? undefined : statusFor(media, state)
  const related = state.entries.filter((e) => e.media.id === media.id && charging(e.status))
  const owned = related.filter((e) => e.ownerId === state.me.id)
  const mine = owned.find((e) => e.status === "removal") ?? owned[0]
  const returning = new Set(related.filter((e) => e.status === "removal").flatMap((e) => e.seasons))
  function seasonLabel(n: number, episodes?: number) {
    if (returning.has(n)) return "Available · Removal requested"
    if (media.episodeMismatch?.includes(n)) return "Check episode count"
    switch (seasonState(media, state, n)) {
      case "requested":
        return "Requested"
      case "partial":
        return "Partly available"
      case "available":
        return "Available"
      default:
        if (media.recovery?.seasons.includes(n)) return "Request again"
        return episodes
          ? episodes + " episodes"
          : media.external === "available"
            ? "Available"
            : "Check library"
    }
  }
  async function submit() {
    if (busy || !profile || size <= 0 || free < size || mixed) return
    setBusy(true)
    setError("")
    try {
      await mutate(
        "request",
        { id: media.id, profileId: profile.id, estimate: size, seasons: selected },
        media.title + " requested",
      )
      close()
    } catch (e) {
      if (e instanceof ApiError && e.code === "duplicate") {
        setCollision(true)
        try {
          const { media: latest, stored } = await call("details", { id: initial.id })
          if (latest) {
            setMedia(latest)
            setStored(stored)
          }
        } catch {
          /* The state refresh can still resolve another member's claim. */
        }
      } else setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <Modal
      title={media.title}
      subtitle={media.kind === "movie" ? "Movie details" : "TV show details"}
      onClose={() => {
        if (!busy) close()
      }}
      extra="media-modal"
    >
      <div className="detail-top">
        <Art media={media} />
        <div>
          <h2 aria-hidden="true">{media.title}</h2>
          <Facts media={media} />
          <p>{media.synopsis || "No synopsis available."}</p>
        </div>
      </div>
      {stored && <StoredDetails item={stored} state={state} mutate={mutate} />}
      {!loading && !!media.episodeMismatch?.length && (
        <ErrorLine
          text={
            namesForSeasons(media.episodeMismatch) +
            " · Sonarr and the catalog disagree about the episodes. Ask an admin to check before requesting again."
          }
        />
      )}
      {!loading && changed && (
        <div className="claim-notice" role="status">
          <Clock3 size={19} />
          <div>
            <strong>{collisionTitle}</strong>
            <p>
              No extra space was reserved.{" "}
              {openSeasons.length > 0 ? "Review the remaining seasons before requesting." : ""}
            </p>
          </div>
        </div>
      )}
      {loading ? (
        <Busy label="Checking availability" />
      ) : failure ? (
        <>
          <ErrorLine text={failure} />
          <Button
            onClick={() => {
              setFailure("")
              setLoading(true)
              setAttempt((x) => x + 1)
            }}
          >
            Try again
          </Button>
        </>
      ) : status ? (
        <div className="existing">
          {mine && !returning.size ? (
            <StatusTag status={mine.status} label={deliveryLabel(mine)} />
          ) : (
            <strong className={"library-state " + (media.diskFormat ? "disk" : status)}>
              {status === "available" && !media.diskFormat ? <CircleCheck size={18} /> : <Clock3 size={18} />}
              {status === "available" && media.plexUrl ? "Available on Plex" : titleStatus(media, state)}
            </strong>
          )}
          {media.kind === "tv" && (
            <div className="season-summary">
              {media.seasons?.map((s) => (
                <span key={s.number}>
                  Season {s.number} · {seasonLabel(s.number)}
                </span>
              ))}
            </div>
          )}
          <p>
            {mine
              ? "See this title in " + (mine.status === "ready" ? "Storage" : "Requests") + " for details."
              : media.diskFormat
                ? "This file is stored on the server. It has no playable Plex copy."
                : status === "available"
                  ? stored
                    ? "Watching in Plex uses no quota. Only assigned files count toward a member’s limit."
                    : "It’s already in your shared library. This title won’t use your space."
                  : media.episodeMismatch?.length
                    ? "Reelspace is holding this selection for a library check. No new space was reserved."
                    : status === "partial"
                      ? "Some episodes are available. Ask the admin about missing seasons to avoid duplicate files."
                      : "This title is already being requested. You won’t be charged again."}
          </p>
          <div className="actions">
            <SaveButton media={media} state={state} mutate={mutate} />
            {mine && (
              <Button onClick={() => go(mine.status === "ready" ? "storage" : "requests", mine.id)}>
                {mine.status === "ready" ? "Manage storage" : "View requests"}
              </Button>
            )}
            {media.plexUrl && (
              <Button asChild>
                <a href={media.plexUrl} rel="noopener noreferrer" target="_blank">
                  Open Plex <ArrowUpRight />
                </a>
              </Button>
            )}
          </div>
        </div>
      ) : (
        <>
          {media.kind === "tv" && (
            <div className="season-picker">
              {media.plexUrl && (
                <a
                  className="link-button season-plex-link"
                  href={media.plexUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Open existing episodes in Plex <ArrowUpRight size={16} />
                </a>
              )}
              <div className="between">
                <strong>Choose seasons</strong>
                {!!openSeasons.length && (
                  <button
                    className="link-button"
                    onClick={() => {
                      setCollision(false)
                      setSelected(
                        selected.length === openSeasons.length ? [] : openSeasons.map((s) => s.number),
                      )
                    }}
                  >
                    {selected.length === openSeasons.length ? "Clear" : "Select all"}
                  </button>
                )}
              </div>
              {!media.seasons?.length && <p>No released seasons to request yet.</p>}
              <div className="season-grid">
                {media.seasons?.map((s) => {
                  const occupied = seasonState(media, state, s.number)
                  return (
                    <label key={s.number} data-occupied={occupied}>
                      {!!occupied &&
                        (occupied === "requested" ? <Clock3 size={18} /> : <CircleCheck size={18} />)}
                      <Checkbox
                        disabled={!!occupied}
                        checked={selected.includes(s.number)}
                        onCheckedChange={(checked) => {
                          setCollision(false)
                          setSelected(
                            checked ? [...selected, s.number] : selected.filter((n) => n !== s.number),
                          )
                        }}
                      />
                      <span>
                        Season {s.number}
                        <small>{seasonLabel(s.number, s.episodes)}</small>
                      </span>
                    </label>
                  )
                })}
              </div>
            </div>
          )}
          {profile ? (
            <div className="quote">
              {state.me.role === "admin" && !fixedProfile ? (
                <div className="profile-choice">
                  <SelectField
                    label={(media.kind === "movie" ? "Radarr" : "Sonarr") + " profile"}
                    value={profile.id}
                    onChange={(value) => {
                      setOverride(Number(value))
                      setError("")
                    }}
                  >
                    {choices.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {eligible ? " · " + describeSize(p.size) : ""}
                      </option>
                    ))}
                  </SelectField>
                </div>
              ) : (
                <div>
                  <span>{media.kind === "movie" ? "Radarr" : "Sonarr"} profile</span>
                  <strong>{profile.name}</strong>
                </div>
              )}
              <div>
                <span>Estimated size</span>
                <strong>{eligible ? describeSize(size) : "Choose seasons"}</strong>
              </div>
              <div>
                <span>{eligible && size > free ? "Space needed" : "Free after request"}</span>
                <strong className={eligible && size > free ? "negative" : "positive"}>
                  {describeSize(Math.abs(free - size), true)}
                </strong>
              </div>
            </div>
          ) : (
            <ErrorLine text="Your profile isn’t available. Ask your admin to sync the server." />
          )}
          {conflict && (
            <ErrorLine
              text={
                media.kind === "movie"
                  ? "The saved Radarr profile differs from yours. Ask your admin to match it."
                  : "Another season uses a different Sonarr profile. Ask the admin to match it."
              }
            />
          )}
          {mixed ? (
            <ErrorLine text="Request removed seasons separately from new seasons." />
          ) : (
            reacquire && (
              <p className="hint">
                The old files are gone. Approval starts a new {media.kind === "movie" ? "Radarr" : "Sonarr"}{" "}
                search with the existing profile. A download isn’t guaranteed.
              </p>
            )
          )}
          {alternative && (
            <button
              className="link-button fit-profile"
              onClick={() => {
                setOverride(alternative.id)
                setError("")
              }}
            >
              Use {alternative.name} · {describeSize(alternative.size)}
            </button>
          )}
          {canRaise ? (
            <div className="limit-change">
              <p>
                Use {describeSize(extra, true)} of unassigned storage. This leaves{" "}
                {describeSize(pool - extra, true)} for others. Your new limit stays in effect until you change
                it in People.
              </p>
              <Button variant="secondary" disabled={busy} onClick={raiseLimit}>
                Raise my limit to {newLimit} GB
              </Button>
            </div>
          ) : (
            <p className="hint">
              {eligible && size > free
                ? "There isn’t enough room. Save this for later, cancel a pending request, or ask to remove media in Storage."
                : state.me.autoApprove && !reacquire && state.server?.writes !== false
                  ? "Auto-approval is on. A matching request can start downloading immediately. Track it in Requests."
                  : "Submitting reserves the estimate. After import, the actual file size counts toward your limit."}
            </p>
          )}
          <ErrorLine text={error} />
          <div className="actions">
            <SaveButton media={media} state={state} mutate={mutate} />
            {eligible && size > free ? (
              <Button onClick={() => go("storage")}>Manage storage</Button>
            ) : (
              <Button onClick={submit} disabled={busy || !eligible || !profile || !size || conflict || mixed}>
                {busy ? (
                  "Requesting…"
                ) : (
                  <>
                    <Plus />
                    {reacquire
                      ? "Request again"
                      : media.kind === "movie"
                        ? "Request movie"
                        : "Request seasons"}
                  </>
                )}
              </Button>
            )}
          </div>
        </>
      )}
    </Modal>
  )
}
