"use client"
import { useCallback, useEffect, useRef, useState } from "react"
import {
  Bookmark,
  ChevronDown,
  Compass,
  HardDrive,
  LibraryBig,
  ListChecks,
  Inbox,
  LogOut,
  Search,
  ServerCog,
  UserRound,
  Users,
  X,
  ArrowLeftRight,
  Clapperboard,
  TriangleAlert,
  Clock3,
} from "lucide-react"
import { Toaster, toast } from "sonner"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuLabel,
} from "./ui/dropdown-menu"
import { Button } from "./ui/button"
import { Busy, Empty, ErrorLine, Logo, StorageLine } from "./common"
import { Discover, MediaDialog, SearchPage } from "./discover"
import { LibraryView } from "./library"
import { Cleanup, Archive } from "./cleanup"
import { Requests, Storage } from "./requests"
import { inDelivery, needsHelp } from "./delivery"
import { People, Server, Account } from "./admin"
import {
  ApiError,
  browserDevice,
  call,
  errorText,
  initials,
  type Mutate,
  type Page,
  type ResponseData,
} from "@/lib/client"
import { remaining, type Catalog, type Media, type State } from "@/lib/model"

const titles: Record<Page, string> = {
  discover: "Discover",
  library: "Library",
  cleanup: "Storage review",
  archive: "Removed titles",
  requests: "Requests",
  storage: "My storage",
  people: "People",
  saved: "Saved",
  server: "Server settings",
  account: "Account",
  search: "Search",
}
const destinations = [
  { page: "discover", icon: Compass },
  { page: "library", icon: LibraryBig },
  { page: "requests", icon: Inbox },
  { page: "storage", icon: HardDrive },
  { page: "people", icon: Users },
] as const
function resumeTarget(value: string) {
  return [
    "#archive",
    "#library",
    "#cleanup",
    "#cleanup/played",
    "#cleanup/history",
    "#storage",
    "#requests",
  ].includes(value)
    ? value
    : ""
}
function readHash(): Page {
  const key = window.location.hash.slice(1)
  if (key === "cleanup/played" || key === "cleanup/history") return "cleanup"
  return Object.hasOwn(titles, key) ? (key as Page) : "discover"
}
function Header({
  state,
  page,
  go,
  query,
  setQuery,
  mutate,
  signOut,
}: {
  state: State
  page: Page
  go: (p: Page) => void
  query: string
  setQuery: (q: string) => void
  mutate: Mutate
  signOut: () => void
}) {
  const admin = state.me.role === "admin"
  const search = useRef<HTMLInputElement>(null)
  const [menu, setMenu] = useState(false)
  const count = admin
    ? state.entries.filter((e) => ["pending", "removal", "attention"].includes(e.status) || needsHelp(e))
        .length
    : 0
  const waiting = admin
    ? state.users?.filter((p) => p.access === "pending" || p.space?.status === "pending").length || 0
    : 0
  function focusSearch() {
    go("search")
    requestAnimationFrame(() => search.current?.focus())
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (document.querySelector('[role="dialog"]')) return
      if (
        ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") ||
        (e.key === "/" &&
          !(
            e.target instanceof HTMLInputElement ||
            e.target instanceof HTMLTextAreaElement ||
            e.target instanceof HTMLSelectElement
          ))
      ) {
        e.preventDefault()
        go("search")
        requestAnimationFrame(() => search.current?.focus())
      }
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [go])
  const nav = (
    <nav aria-label="Main">
      {destinations
        .filter((d) => d.page !== "people" || admin)
        .filter((d) => d.page !== "library" || state.library)
        .map(({ page: dest, icon: Icon }) => {
          const badge = dest === "requests" ? count : dest === "people" ? waiting : 0
          return (
            <button
              key={dest}
              className={"nav-" + dest}
              onClick={() => go(dest)}
              aria-current={page === dest ? "page" : undefined}
            >
              <Icon size={19} />
              <span>{titles[dest]}</span>
              {badge > 0 && <span className="nav-count">{badge}</span>}
            </button>
          )
        })}
    </nav>
  )
  const searching = page === "search"
  return (
    <>
      <header data-view={page} className={"topbar " + (searching ? "searching" : "")}>
        <div className="container-in">
          <button className="brand-button" aria-label="Reelspace home" onClick={() => go("discover")}>
            <Logo />
          </button>
          {nav}
          <div className="top-actions">
            <div className="search-box">
              <Search size={19} />
              <input
                ref={search}
                type="search"
                maxLength={100}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value)
                  if (page !== "search") go("search")
                }}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.preventDefault()
                    go("discover")
                    search.current?.blur()
                  }
                }}
                aria-label="Search movies and TV"
                placeholder={state.library ? "Search titles…" : "Search movies, TV shows…"}
              />
              {searching ? (
                <button
                  aria-label="Close search"
                  onClick={() => {
                    go("discover")
                  }}
                >
                  <X size={18} />
                </button>
              ) : (
                <kbd>⌘ K</kbd>
              )}
            </div>
            <button className="small-search icon-btn" aria-label="Search" onClick={focusSearch}>
              <Search />
            </button>
            <button className="quota-shortcut" onClick={() => go("storage")} title="View storage usage">
              <StorageLine person={state.me} />
            </button>
            <DropdownMenu open={menu} onOpenChange={setMenu}>
              <DropdownMenuTrigger asChild>
                <button aria-label={"Account menu, " + initials(state.me.name)} className="avatar-toggle">
                  <span className="avatar">{initials(state.me.name)}</span>
                  <ChevronDown size={15} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="profile-menu" align="end" sideOffset={12}>
                <DropdownMenuLabel>
                  {state.me.name}
                  <small>
                    {admin ? "Admin" : "User"} · {state.serverName}
                  </small>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => go("account")}>
                  <UserRound />
                  Account
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => go("saved")}>
                  <Bookmark />
                  Saved for later
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => go("storage")}>
                  <HardDrive />
                  My storage
                </DropdownMenuItem>
                {admin && (
                  <>
                    <DropdownMenuItem onSelect={() => go("people")}>
                      <Users />
                      People
                    </DropdownMenuItem>
                    {state.library && (
                      <DropdownMenuItem onSelect={() => go("cleanup")}>
                        <ListChecks /> Storage review
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem onSelect={() => go("server")}>
                      <ServerCog />
                      Server settings
                    </DropdownMenuItem>
                  </>
                )}
                <DropdownMenuSeparator />
                {state.demo ? (
                  <DropdownMenuItem
                    onSelect={async () => {
                      try {
                        await mutate("switch", { role: admin ? "user" : "admin" })
                        go("discover")
                      } catch (e) {
                        toast.error(errorText(e))
                      }
                    }}
                  >
                    <ArrowLeftRight />
                    Switch to {admin ? "user" : "admin"} demo
                  </DropdownMenuItem>
                ) : (
                  <DropdownMenuItem onSelect={signOut}>
                    <LogOut />
                    Sign out
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </header>
      <div className="mobile-nav">{nav}</div>
    </>
  )
}

function Login({ problem, invite, reset }: { problem: string; invite: string; reset: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  useEffect(() => {
    function returned() {
      setBusy(false)
    }
    window.addEventListener("pageshow", returned)
    return () => window.removeEventListener("pageshow", returned)
  }, [])
  async function start() {
    if (busy) return
    setBusy(true)
    setError("")
    try {
      const device = browserDevice()
      signInStorage()
      const result = await call("plex-start", { device, invite: invite || undefined })
      if (!result.challenge || !result.url || new URL(result.url).origin !== "https://app.plex.tv")
        throw new Error("Can’t open Plex. Try again.")
      signInStorage().setItem("reelspace-signin", result.challenge)
      signInStorage().setItem("reelspace-return", resumeTarget(location.hash))
      window.location.assign(result.url)
    } catch (e) {
      setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <main className="gate">
      <img src="/art/orbit-wide.jpg" alt="" className="gate-art" />
      <div className="gate-panel">
        <Logo />
        <section>
          <h1>{invite ? "Join the library" : "Welcome back"}</h1>
          <p>
            {invite
              ? "Use the Plex account that received this invitation."
              : "Sign in with Plex to request movies and TV shows for your shared library."}
          </p>
          <Button className="plex-button" disabled={busy} onClick={start}>
            <span className="plex-mark" />
            {busy ? "Opening Plex…" : "Continue with Plex"}
          </Button>
          <ErrorLine text={error || problem} />
          {invite && (
            <button className="link-button" onClick={reset}>
              Continue without invitation
            </button>
          )}
        </section>
        <footer>
          <a href="/privacy">Privacy</a>
          <a href="/support">Help</a>
        </footer>
      </div>
    </main>
  )
}
function signInStorage() {
  try {
    const storage = window.sessionStorage
    storage.setItem("reelspace-check", "1")
    storage.removeItem("reelspace-check")
    return storage
  } catch {
    throw new ApiError("Allow cookies and site data for Reelspace, then reload this page.", 0, "storage")
  }
}
async function startSession(live: boolean) {
  if (live) {
    const tab = signInStorage()
    const join = location.hash.match(/^#join=([\w-]{43})$/)?.[1]
    if (join) {
      tab.setItem("reelspace-invitation", join)
      history.replaceState(null, "", "/")
    }
  }
  if (live && new URLSearchParams(window.location.search).get("plex") === "return") {
    const challenge = sessionStorage.getItem("reelspace-signin")
    if (!challenge) throw new Error("Please start sign-in again from this browser.")
    for (let i = 0; i < 7; i++) {
      const result = await call("plex-finish", { challenge })
      if (!result.waiting) {
        sessionStorage.removeItem("reelspace-signin")
        sessionStorage.removeItem("reelspace-invitation")
        const dest = resumeTarget(sessionStorage.getItem("reelspace-return") || "")
        sessionStorage.removeItem("reelspace-return")
        const allowed = !dest.startsWith("#cleanup") || result.state?.me.role === "admin"
        history.replaceState(null, "", "/" + (allowed ? dest : ""))
        return result
      }
      await new Promise((resolve) => setTimeout(resolve, 1200))
    }
    throw new Error("Plex didn’t confirm sign-in. Try again.")
  }
  // An invite requires a fresh Plex identity, even if a pending member signed in here earlier.
  if (live && sessionStorage.getItem("reelspace-invitation")) return {}
  try {
    const data = await call("session")
    return data.state || live ? data : call("demo")
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return live ? {} : call("demo")
    throw e
  }
}

export function Reelspace({ live, install }: { live: boolean; install: boolean }) {
  const [state, setState] = useState<State>()
  const [catalog, setCatalog] = useState<Catalog>()
  const [selected, setSelected] = useState<Media>()
  const [page, setPage] = useState<Page>("discover")
  const [jump, setJump] = useState<{ id: string; key: string }>()
  const [query, setQuery] = useState("")
  const [started, setStarted] = useState(false)
  const [invite, setInvite] = useState("")
  const [problem, setProblem] = useState("")
  const [catalogError, setCatalogError] = useState("")
  const [retry, setRetry] = useState(0)
  const boot = useRef<Promise<ResponseData> | null>(null)
  const revision = useRef(0)
  const changing = useRef(0)
  const reconcile = useRef(false)
  // Only store an opaque key in browser history. Search text and titles stay in this session.
  const views = useRef(new Map<string, { query: string; media?: Media }>())
  const remember = useCallback((dest: Page, q: string, media?: Media, replace = false) => {
    const key = crypto.randomUUID()
    if (views.current.size >= 150) views.current.delete(views.current.keys().next().value!)
    views.current.set(key, { query: q, media })
    const url = dest === "discover" ? "/" : "/#" + dest
    if (replace) history.replaceState({ rsView: key }, "", url)
    else history.pushState({ rsView: key }, "", url)
  }, [])
  const [offline, setOffline] = useState(false)
  const go = useCallback(
    (dest: Page, entryId?: string) => {
      setSelected(undefined)
      setJump(entryId ? { id: entryId, key: crypto.randomUUID() } : undefined)
      setPage(dest)
      if (dest !== "search") setQuery("")
      const inDialog = !!views.current.get(history.state?.rsView)?.media
      if (readHash() !== dest || inDialog) remember(dest, "", undefined, inDialog)
      window.scrollTo({ top: 0, behavior: "instant" })
    },
    [remember],
  )
  useEffect(() => {
    if (!jump) return
    // Let the originating dialog release focus and the scroll lock first.
    const frame = requestAnimationFrame(() => {
      const row = document.getElementById("entry-" + jump.id)
      if (!row) return
      // Sonner restores the previous focus synchronously on WebKit. Let
      // the toast finish its blur before moving to the request.
      const focused = document.activeElement
      if (focused instanceof HTMLElement && focused.closest("[data-sonner-toaster]")) focused.blur()
      row.focus({ preventScroll: true })
      row.scrollIntoView({ behavior: "instant", block: "center" })
    })
    return () => cancelAnimationFrame(frame)
  }, [jump])
  useEffect(() => {
    if (!started || page !== "search" || selected || readHash() !== "search") return
    const item = views.current.get(history.state?.rsView)
    if (item) item.query = query
    else remember("search", query, undefined, true)
  }, [query, started, page, selected, remember])
  function openMedia(media: Media) {
    remember(page, query, media)
    setSelected(media)
  }
  function closeMedia() {
    if (views.current.get(history.state?.rsView)?.media) history.back()
    else setSelected(undefined)
  }
  useEffect(() => {
    function navigate() {
      if (live && /^#join=[\w-]{43}$/.test(location.hash)) {
        location.reload()
        return
      }
      const last = views.current.get(history.state?.rsView)
      setJump(undefined)
      setSelected(last?.media)
      setPage(readHash())
      setQuery(last?.query || "")
    }
    window.addEventListener("popstate", navigate)
    let ignore = false
    boot.current ??= startSession(live)
    boot.current
      .then(({ state: s }) => {
        if (ignore) return
        if (s) setState(s)
        setPage(readHash())
      })
      .catch((e) => {
        if (!ignore) setProblem(errorText(e))
      })
      .finally(() => {
        if (ignore) return
        if (location.search.includes("plex=return")) history.replaceState(null, "", "/")
        try {
          if (live) setInvite(signInStorage().getItem("reelspace-invitation") || "")
        } catch (error) {
          setProblem(errorText(error))
        }
        setStarted(true)
      })
    return () => {
      ignore = true
      window.removeEventListener("popstate", navigate)
    }
  }, [live])
  const loggedIn = state?.me.id
  const active = state?.me.access === "active"
  const tracking = state?.entries.some(inDelivery)
  const clear = useCallback(() => {
    views.current.clear()
    reconcile.current = false
    revision.current++
    setState(undefined)
    setSelected(undefined)
    setCatalog(undefined)
    setProblem("")
    setOffline(false)
    go("discover")
  }, [go])
  const refresh = useCallback(async () => {
    if (changing.current) {
      reconcile.current = true
      return
    }
    const seq = ++revision.current
    try {
      const data = await call("state")
      if (revision.current === seq) {
        setState(data.state)
        setOffline(false)
      }
    } catch (e) {
      if (revision.current !== seq) return
      if (e instanceof ApiError && [401, 403].includes(e.status)) {
        clear()
        setProblem(errorText(e))
      } else setOffline(true)
    }
  }, [clear])
  useEffect(() => {
    if (!loggedIn) return
    const visible = () => {
      if (document.visibilityState === "visible") void refresh()
    }
    const timer = window.setInterval(visible, active && !tracking ? 45000 : 15000)
    window.addEventListener("online", visible)
    document.addEventListener("visibilitychange", visible)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener("online", visible)
      document.removeEventListener("visibilitychange", visible)
    }
  }, [loggedIn, active, tracking, refresh])
  useEffect(() => {
    if (!active) return
    const ctrl = new AbortController()
    call("discover", {}, ctrl.signal)
      .then((d) => {
        if (!ctrl.signal.aborted) {
          setCatalog(d.catalog)
          setCatalogError("")
        }
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setCatalogError(errorText(e))
      })
    return () => ctrl.abort()
  }, [active, retry, state?.library?.bytes, state?.library?.files])
  const mutate: Mutate = useCallback(
    async (action, body, message) => {
      const seq = ++revision.current
      changing.current++
      if (changing.current > 1) reconcile.current = true
      try {
        const data = await call(action, body)
        if (data.state && seq === revision.current) {
          if (action === "switch" || action === "demo") views.current.clear()
          setState(data.state)
        } else if (data.state) reconcile.current = true
        if (message && action === "request") {
          toast.success(message, {
            action: { label: "Track", onClick: () => go("requests", data.requestId) },
          })
        } else if (message) toast.success(message)
        return data
      } catch (e) {
        if (e instanceof ApiError && e.status === 401) clear()
        else if (e instanceof ApiError && [0, 403, 409, 502, 503].includes(e.status)) reconcile.current = true
        throw e
      } finally {
        changing.current--
        if (reconcile.current && !changing.current) {
          reconcile.current = false
          void refresh()
        }
      }
    },
    [clear, refresh, go],
  )
  const signOut = useCallback(async () => {
    try {
      await call("sign-out")
      clear()
    } catch (e) {
      toast.error(errorText(e))
    }
  }, [clear])
  if (!started)
    return (
      <main className="splash">
        <Logo />
        <Busy label="Opening your library" />
      </main>
    )
  if (!state)
    return live ? (
      <Login
        invite={invite}
        problem={problem}
        reset={() => {
          sessionStorage.removeItem("reelspace-invitation")
          location.replace("/")
        }}
      />
    ) : (
      <main className="splash">
        <Logo />
        <ErrorLine text={problem || "Please reopen the demo."} />
        <Button onClick={() => location.reload()}>Try again</Button>
      </main>
    )
  if (!active)
    return (
      <main className="pending-screen">
        <Logo />
        {page === "account" ? (
          <Account state={state} mutate={mutate} signOut={signOut} install={false} />
        ) : (
          <Empty
            title="Waiting for access"
            icon={<Clock3 />}
            action={
              <div className="actions">
                <Button variant="secondary" onClick={signOut}>
                  Sign out
                </Button>
                <Button onClick={refresh}>Check access</Button>
              </div>
            }
          >
            You’re signed in as {state.me.name}. Your server admin can now set your storage limit and approve
            access in People.
          </Empty>
        )}
        <button className="link-button" onClick={() => go(page === "account" ? "discover" : "account")}>
          {page === "account" ? "Back" : "Account"}
        </button>
      </main>
    )
  const args = { state, mutate, go, onOpen: openMedia }
  const admin = state.me.role === "admin"
  const current =
    (!admin && (page === "people" || page === "server" || page === "cleanup")) ||
    (!state.library && (page === "archive" || page === "cleanup"))
      ? "discover"
      : page
  return (
    <>
      <a className="skip-link" href="#main-content">
        Skip navigation
      </a>
      <Header
        state={state}
        page={current}
        go={go}
        query={query}
        setQuery={setQuery}
        mutate={mutate}
        signOut={signOut}
      />
      {(offline || state.warning || remaining(state.me) < 0) && (
        <div className="banner" role="status">
          <TriangleAlert size={17} />
          {offline
            ? "Connection lost. Showing the last known state."
            : state.warning || "Storage limit exceeded. Free space to request more."}
          <button onClick={() => (offline ? refresh() : go(state.warning && admin ? "server" : "storage"))}>
            {offline ? "Retry" : "Details"}
          </button>
        </div>
      )}
      <main id="main-content" className="app-main" tabIndex={-1}>
        {current === "discover" &&
          (catalog ? (
            <Discover {...args} catalog={catalog} />
          ) : catalogError ? (
            <Empty
              title="Couldn’t load titles"
              icon={<Clapperboard />}
              action={
                <Button
                  onClick={() => {
                    setCatalogError("")
                    setRetry((i) => i + 1)
                  }}
                >
                  Try again
                </Button>
              }
            >
              {catalogError}
            </Empty>
          ) : (
            <div className="loading-catalog">
              <Busy label="Finding titles" />
            </div>
          ))}
        {current === "requests" && <Requests key={jump?.key} {...args} />}
        {current === "library" && <LibraryView {...args} />}
        {current === "cleanup" && admin && <Cleanup {...args} />}
        {current === "archive" && <Archive {...args} />}
        {current === "storage" && <Storage key={jump?.key} {...args} />}
        {current === "people" && admin && <People {...args} />}
        {current === "server" && admin && <Server {...args} />}
        {current === "account" && (
          <Account state={state} mutate={mutate} install={install} signOut={signOut} />
        )}
        {(current === "saved" || current === "search") && (
          <SearchPage key={current} query={query} saved={current === "saved"} {...args} />
        )}
      </main>
      {selected && <MediaDialog media={selected} close={closeMedia} {...args} />}
      <Toaster theme="dark" richColors position="bottom-center" offset={90} mobileOffset={{ bottom: 90 }} />
    </>
  )
}
