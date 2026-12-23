"use client"
import Link from "next/link"
import { useEffect, useState } from "react"
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  History,
  Link2,
  LogOut,
  Settings2,
  ShieldCheck,
  Smartphone,
  UserPlus,
  Users,
  UserRound,
  RotateCcw,
} from "lucide-react"
import { toast } from "sonner"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { Tabs, TabsList, TabsTrigger, TabsContent } from "./ui/tabs"
import { Switch } from "./ui/switch"
import { Checkbox } from "./ui/checkbox"
import { Badge } from "./ui/badge"
import { Busy, Empty, ErrorLine, Meter, Modal, PageHead, SelectField } from "./common"
import { SyncButton } from "./requests"
import { SpaceReview } from "./space"
import { DriveOverview } from "./library"
import {
  commitment,
  describeSize,
  GB,
  profileOf,
  unassigned,
  type Person,
  type State,
  type DirectoryItem,
  type Invite,
} from "@/lib/model"
import { call, errorText, initials, shortDate, type Mutate, type Page } from "@/lib/client"
interface Props {
  state: State
  mutate: Mutate
  go: (p: Page) => void
}
function CopyLink({ text }: { text: string }) {
  const [done, setDone] = useState(false)
  return (
    <div className="copy-box">
      <Input readOnly aria-label="Invitation link" value={text} onFocus={(e) => e.target.select()} />
      <Button
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text)
            setDone(true)
          } catch {
            toast.error("Select the link and copy it manually.")
          }
        }}
      >
        {done ? <Check /> : <Copy />}
        {done ? "Copied" : "Copy"}
      </Button>
    </div>
  )
}
function MemberForm({
  state,
  person,
  mutate,
  close,
}: {
  state: State
  person?: Person
  mutate: Mutate
  close: () => void
}) {
  const hasDirectory = state.demo || state.server!.services.includes("Overseerr")
  const [source, setSource] = useState(hasDirectory ? "directory" : "email")
  const [directory, setDirectory] = useState<DirectoryItem[]>()
  const [connection, setConnection] = useState("")
  const [plexId, setPlex] = useState("")
  const [email, setEmail] = useState("")
  const [role, setRole] = useState(person?.role || "user")
  const [paused, setPaused] = useState(person?.access === "paused")
  const [autoApprove, setAutoApprove] = useState(person?.autoApprove ?? false)
  const [confirmed, setConfirmed] = useState(false)
  const [quota, setQuota] = useState(
    String(
      person?.quota
        ? person.quota / GB
        : Math.max(1, Math.min(100, Math.floor(unassigned(state.server!) / GB))),
    ),
  )
  const [movie, setMovie] = useState(
    person?.movieProfile || state.profiles.find((p) => p.kind === "movie" && p.preferred)?.id || 0,
  )
  const [tv, setTV] = useState(
    person?.tvProfile || state.profiles.find((p) => p.kind === "tv" && p.preferred)?.id || 0,
  )
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [link, setLink] = useState("")
  const server = state.server!
  const unallocated = Math.max(0, unassigned(server)) + (person ? commitment(person) : 0)
  const pending = person?.access === "pending"
  const locked = person?.owner || person?.id === state.me.id
  useEffect(() => {
    if (person || !hasDirectory) return
    const ctrl = new AbortController()
    call("directory", {}, ctrl.signal)
      .then(({ directory = [] }) => {
        if (!ctrl.signal.aborted) {
          setDirectory(directory)
          setPlex(directory[0]?.plexId || "")
        }
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) setConnection(errorText(e))
      })
    return () => ctrl.abort()
  }, [person, hasDirectory])
  if (link)
    return (
      <Modal
        title={state.demo ? "Demo invitation" : "Invitation ready"}
        subtitle={
          state.demo
            ? "This link demonstrates a seven-day invite. Only a connected server can redeem it."
            : "Share this one-time link privately with " + email + ". It expires in seven days."
        }
        onClose={close}
      >
        <CopyLink text={link} />
        <div className="actions">
          <Button variant="secondary" onClick={close}>
            Done
          </Button>
        </div>
      </Modal>
    )
  const pausing = person && paused && person.access !== "paused"
  const promotion = person && !pausing && person.role !== "admin" && role === "admin"
  const movies = state.profiles.filter((p) => p.kind === "movie"),
    shows = state.profiles.filter((p) => p.kind === "tv")
  const radarr = movies.find((p) => p.id === movie),
    sonarr = shows.find((p) => p.id === tv)
  const allowed =
    !!pausing ||
    ((!!person || source === "email" || !!plexId) && (!promotion || confirmed) && !!radarr && !!sonarr)
  return (
    <Modal
      title={person ? (pending ? "Approve " + person.name : "Manage " + person.name) : "Add a member"}
      subtitle={
        person
          ? "Changes to profiles affect new requests."
          : "Everyone signs in with Plex. Adding access here doesn’t change Plex library sharing."
      }
      onClose={() => {
        if (!busy) close()
      }}
    >
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault()
          setError("")
          if (busy || !allowed) return
          if (pausing) {
            setBusy(true)
            try {
              await mutate("pause", { id: person.id, revision: person.revision }, "Access paused")
              close()
            } catch (e) {
              setError(errorText(e))
            } finally {
              setBusy(false)
            }
            return
          }
          const limit = Number(quota)
          if (!Number.isInteger(limit) || limit < 1) {
            setError("Enter whole gigabytes.")
            return
          }
          if (limit * GB > unallocated && limit * GB !== person?.quota) {
            setError("Only " + describeSize(Math.max(0, unallocated)) + " is available for this member.")
            return
          }
          setBusy(true)
          try {
            const grant = {
              quota: limit,
              movieProfile: movie,
              tvProfile: tv,
              autoApprove: !paused && autoApprove,
            }
            if (person) {
              await mutate(
                "member",
                {
                  id: person.id,
                  revision: person.revision,
                  role,
                  access: paused ? "paused" : "active",
                  ...grant,
                },
                pending ? "Access granted" : "Member updated",
              )
              close()
            } else if (source === "directory") {
              await mutate("add", { ...grant, plexId }, "Member added")
              close()
            } else {
              const response = await mutate("invite", { ...grant, email })
              setLink(window.location.origin + "/#join=" + response.code)
            }
          } catch (e) {
            setError(errorText(e))
          } finally {
            setBusy(false)
          }
        }}
      >
        {!person && (
          <>
            <Tabs value={source} onValueChange={setSource}>
              {hasDirectory && (
                <TabsList aria-label="Member source">
                  <TabsTrigger value="directory">
                    <Users />
                    Plex users
                  </TabsTrigger>
                  <TabsTrigger value="email">
                    <Link2 />
                    Invite link
                  </TabsTrigger>
                </TabsList>
              )}
              <TabsContent value="directory">
                {connection ? (
                  <ErrorLine text={connection} />
                ) : !directory ? (
                  <Busy label="Reading Plex users" />
                ) : directory.length ? (
                  <SelectField label="Plex user in Overseerr" value={plexId} onChange={setPlex}>
                    {directory.map((item) => (
                      <option key={item.plexId} value={item.plexId}>
                        {item.name} (#{item.plexId})
                      </option>
                    ))}
                  </SelectField>
                ) : (
                  <p className="hint">
                    All known Plex users have been added. Use an invite link for someone new.
                  </p>
                )}
              </TabsContent>
              <TabsContent value="email">
                <label className="field">
                  Plex email
                  <Input
                    type="email"
                    required
                    placeholder="friend@example.com"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                  <small>You’ll get a link to copy. No email will be sent.</small>
                  {!hasDirectory && (
                    <small>You can also grant access after someone signs in with Plex.</small>
                  )}
                </label>
              </TabsContent>
            </Tabs>
          </>
        )}
        {!pausing && (
          <>
            <label className="field">
              Storage limit (GB)
              <Input
                inputMode="numeric"
                required
                type="number"
                min={1}
                max={5_000_000}
                step={1}
                value={quota}
                onChange={(e) => setQuota(e.target.value)}
              />
              <small>
                {describeSize(unallocated)} available to assign
                {person ? " · " + describeSize(person.used + person.reserved) + " in use" : ""}
              </small>
            </label>
            {server.volume &&
              Math.floor(unallocated / GB) > 0 &&
              Math.floor(unallocated / GB) !== Number(quota) && (
                <button
                  type="button"
                  className="link-button use-remaining"
                  onClick={() => setQuota(String(Math.floor(unallocated / GB)))}
                >
                  Use the full {Math.floor(unallocated / GB)} GB available
                </button>
              )}
            <div className="form-row">
              <SelectField label="Radarr movies" value={movie} onChange={(v) => setMovie(Number(v))}>
                {!radarr && (
                  <option disabled value={movie}>
                    Choose profile
                  </option>
                )}
                {movies.map((p) => (
                  <option value={p.id} key={p.id}>
                    {p.name} · {p.rate} GB/h
                  </option>
                ))}
              </SelectField>
              <SelectField label="Sonarr TV" value={tv} onChange={(v) => setTV(Number(v))}>
                {!sonarr && (
                  <option disabled value={tv}>
                    Choose profile
                  </option>
                )}
                {shows.map((p) => (
                  <option value={p.id} key={p.id}>
                    {p.name} · {p.rate} GB/h
                  </option>
                ))}
              </SelectField>
            </div>
            {radarr && sonarr ? (
              <p className="hint">
                A two-hour movie would reserve {describeSize(2 * radarr.rate * GB)}. Eight 45-minute episodes
                would reserve {describeSize(6 * sonarr.rate * GB)}.
                {(2 * radarr.rate > Number(quota) || 6 * sonarr.rate > Number(quota)) &&
                  " For a better fit, choose a smaller profile or increase the limit."}
              </p>
            ) : (
              <ErrorLine text="Choose current Radarr and Sonarr profiles. If none appear, sync the library in Server settings." />
            )}
          </>
        )}
        {!paused && (
          <label className="switch-field approval-preference">
            <span>
              Auto-approve requests
              <small id="approval-help">
                {server.writes
                  ? "Send new requests automatically when the quality profile and storage checks pass. Pending requests and searches for removed files still need review."
                  : "Delivery is disabled on this server. Requests stay pending."}
              </small>
            </span>
            <Switch
              aria-label="Auto-approve requests"
              aria-describedby="approval-help"
              disabled={busy || (!server.writes && !autoApprove)}
              checked={autoApprove}
              onCheckedChange={setAutoApprove}
            />
          </label>
        )}
        {person && !locked && (
          <>
            {!pausing && (
              <>
                <SelectField
                  label="Role"
                  value={role}
                  onChange={(v) => {
                    setRole(v as Person["role"])
                    setConfirmed(false)
                  }}
                >
                  <option value="user">User</option>
                  <option value="admin">Admin</option>
                </SelectField>
                {role === "admin" && (
                  <p className="hint">
                    Admins can approve requests, invite people and change quotas and roles.
                  </p>
                )}
                {promotion && (
                  <label className="grant-check">
                    <Checkbox checked={confirmed} onCheckedChange={(v) => setConfirmed(v === true)} />
                    Grant administrator access to {person.name}
                  </label>
                )}
              </>
            )}
            <label className="switch-field">
              <span>
                {pending ? "Pause instead of approving" : "Pause access"}
                <small>
                  {pending
                    ? "Blocks this Plex account without assigning storage."
                    : "Signs out all devices, turns off auto-approval and revokes unused invites. Existing media and limits stay in place."}
                </small>
              </span>
              <Switch
                checked={paused}
                onCheckedChange={(v) => {
                  setPaused(v)
                  setError("")
                }}
              />
            </label>
          </>
        )}
        <ErrorLine text={error} />
        <div className="actions">
          <Button variant="secondary" type="button" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button disabled={busy || !allowed}>
            {busy
              ? "Saving…"
              : person
                ? pausing
                  ? "Pause access"
                  : pending
                    ? "Grant access"
                    : "Save changes"
                : source === "email"
                  ? "Create link"
                  : "Add member"}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
export function People({ state, mutate, go }: Props) {
  const [edit, setEdit] = useState<Person | "new" | null>(null)
  const [revoke, setRevoke] = useState<Invite | null>(null)
  const [query, setQuery] = useState("")
  const [error, setError] = useState("")
  const server = state.server!
  const people = state
    .users!.filter((p) => p.name.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => Number(b.access === "pending") - Number(a.access === "pending"))
  return (
    <section className="inside container-in narrow">
      <PageHead
        title="People"
        action={
          <Button onClick={() => setEdit("new")}>
            <UserPlus />
            Add member
          </Button>
        }
      >
        {describeSize(server.allocated, true)} allocated · {describeSize(Math.abs(unassigned(server)), true)}{" "}
        {unassigned(server) < 0 ? "over budget" : "unassigned"}
      </PageHead>
      {unassigned(server) < 0 && (
        <ErrorLine text="This drive has less space than the current limits allow. Free up space or review member limits." />
      )}
      <div className="toolbar people-tools">
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          type="search"
          placeholder="Find a member"
          aria-label="Find a member"
        />
        <Button variant="outline" onClick={() => go("server")}>
          <Settings2 />
          Server settings
        </Button>
      </div>
      <SpaceReview state={state} mutate={mutate} />
      <div className="member-list">
        {people.map((p) => (
          <button className="person" key={p.id} onClick={() => setEdit(p)}>
            <span className="avatar">{initials(p.name)}</span>
            <span className="person-name">
              <strong>
                {p.name} {p.id === state.me.id && "(you)"}
              </strong>
              <span>
                {p.owner ? "Owner" : p.role === "admin" ? "Admin" : "User"}
                {p.autoApprove && p.access === "active" && (
                  <small className="auto-on"> · Auto-approval on</small>
                )}
                {p.plexId && <small> · #{p.plexId}</small>}
              </span>
            </span>
            {p.access === "pending" ? (
              <Badge>Needs approval</Badge>
            ) : (
              <div className="person-storage">
                <span>
                  {describeSize(p.used + p.reserved)} of {describeSize(p.quota)}
                  {commitment(p) > p.quota && <small className="short"> · Over limit</small>}
                </span>
                <Meter person={p} compact />
              </div>
            )}
            <span className={"access " + p.access}>
              {p.access === "pending" ? "Pending" : p.access === "active" ? "Active" : "Paused"}
            </span>
            <ChevronRight size={19} />
          </button>
        ))}
      </div>
      {!people.length && (
        <Empty title="No matching members" icon={<UserRound />}>
          Try a shorter name.
        </Empty>
      )}
      {!!state.invites?.length && (
        <div className="group-section">
          <h2>Pending invitations</h2>
          {state.invites.map((i) => (
            <div className="setting-line" key={i.id}>
              <div>
                <strong>{i.email}</strong>
                <p>
                  {describeSize(i.quota)}
                  {i.autoApprove ? " · Auto-approval on" : ""} · Expires {shortDate(i.expires)}
                </p>
              </div>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setRevoke(i)
                  setError("")
                }}
              >
                Revoke
              </Button>
            </div>
          ))}
        </div>
      )}
      {edit && (
        <MemberForm
          state={state}
          person={edit === "new" ? undefined : edit}
          mutate={mutate}
          close={() => setEdit(null)}
        />
      )}
      {revoke && (
        <Modal
          title="Revoke this invitation?"
          subtitle={
            "The link for " +
            revoke.email +
            " will stop working. " +
            describeSize(revoke.quota) +
            " will return to the pool."
          }
          onClose={() => setRevoke(null)}
        >
          <ErrorLine text={error} />
          <div className="actions">
            <Button variant="secondary" onClick={() => setRevoke(null)}>
              Keep invite
            </Button>
            <Button
              variant="destructive"
              onClick={async () => {
                try {
                  await mutate("revoke", { id: revoke.id }, "Invite revoked")
                  setRevoke(null)
                } catch (e) {
                  setError(errorText(e))
                }
              }}
            >
              Revoke invitation
            </Button>
          </div>
        </Modal>
      )}
    </section>
  )
}
export function Server({ state, mutate, go }: Props) {
  const server = state.server!
  const [cap, setCap] = useState(
    String(
      Math.floor(
        (server.volume?.automatic ? server.capacity : (server.volume?.limit ?? server.capacity)) / GB,
      ),
    ),
  )
  const [automatic, setAutomatic] = useState(!!server.volume?.automatic)
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [history, setHistory] = useState(false)
  return (
    <section className="inside container-in narrow">
      <PageHead title="Server settings" action={<SyncButton mutate={mutate} />}>
        {state.serverName} ·{" "}
        {state.demo ? "Isolated demo" : server.writes ? "Approvals enabled" : "Read-only"}
      </PageHead>
      <ErrorLine text={server.error || ""} />
      <DriveOverview state={state} go={go} />
      <div className="settings-grid">
        <div className="group-section">
          <h2>Storage pool{server.volume && " · " + describeSize(server.capacity, true)}</h2>
          <p className="explanation">
            Member limits, outstanding invites and shared requests must fit within this budget.{" "}
            {state.demo
              ? "Demo changes are isolated."
              : server.volume
                ? "The pool follows available space up to any limit you set."
                : "A separate " + server.safetyGB + " GB safety margin is kept on the media volume."}
          </p>
          {server.volume && (
            <label className="setting-line pool-switch">
              <span>Use available disk space</span>
              <Switch
                checked={automatic}
                disabled={busy}
                onCheckedChange={setAutomatic}
                aria-label="Use available disk space"
              />
            </label>
          )}
          <form
            className="inline-form"
            onSubmit={async (e) => {
              e.preventDefault()
              setBusy(true)
              setError("")
              try {
                await mutate(
                  "pool",
                  automatic ? { automatic: true } : { capacity: Number(cap) },
                  "Storage pool updated",
                )
              } catch (e) {
                setError(errorText(e))
              } finally {
                setBusy(false)
              }
            }}
          >
            {!automatic && (
              <label className="field">
                Total storage (GB)
                <Input
                  required
                  type="number"
                  value={cap}
                  inputMode="numeric"
                  min={1}
                  max={server.volume ? Math.floor(server.volume.ceiling / GB) : 5_000_000}
                  step={1}
                  onChange={(e) => setCap(e.target.value)}
                />
              </label>
            )}
            {(!automatic || !server.volume?.automatic) && (
              <Button
                disabled={
                  busy ||
                  (automatic === !!server.volume?.automatic &&
                    Number(cap) === (server.volume?.limit ?? server.capacity) / GB)
                }
              >
                Save
              </Button>
            )}
          </form>
          <ErrorLine text={error} />
          {[
            ["Assigned", server.allocated],
            ["Stored by members", server.used],
            ["Reserved for requests", server.reserved],
            ["Shared requests", server.shared],
            ...((server.overage || 0) > 0 ? [["Above member limits", server.overage!]] : []),
            [unassigned(server) < 0 ? "Over budget" : "Unassigned", Math.abs(unassigned(server))],
          ].map(([name, n]) => (
            <div className="setting-line" key={name}>
              <span>{name}</span>
              <strong>{describeSize(Number(n), true)}</strong>
            </div>
          ))}
          {!!server.overage && (
            <p className="hint">
              Files over a member’s limit count toward the pool. Raising the limit to cover those files
              doesn’t use that space twice.
            </p>
          )}
          <Button variant="outline" onClick={() => go("people")}>
            Manage people <ChevronRight />
          </Button>
          {server.volumes && !server.volume && (
            <div className="volumes">
              <h3>Media folders</h3>
              {(["movie", "tv"] as const).map((kind) => (
                <div className="setting-line" key={kind}>
                  <span>{kind === "movie" ? "Radarr" : "Sonarr"}</span>
                  <strong>{describeSize(server.volumes![kind])} free</strong>
                </div>
              ))}
              <p className="hint">
                These folders may share one drive. New requests leave room for{" "}
                {describeSize(server.outstanding || 0)} in reservations and the {server.safetyGB} GB safety
                margin.
              </p>
            </div>
          )}
        </div>
        <div className="group-section">
          <h2>Quality profiles</h2>
          <p className="explanation">
            {server.services.join(" · ")}
            {server.lastSync ? " · Last checked " + new Date(server.lastSync).toLocaleString() : ""}
          </p>
          {(["movie", "tv"] as const).map((kind) => (
            <div className="profiles" key={kind}>
              <h3>{kind === "movie" ? "Movies" : "TV shows"}</h3>
              {state.profiles
                .filter((p) => p.kind === kind)
                .map((p) => (
                  <div className="setting-line" key={p.id}>
                    <span>
                      {p.name} {p.preferred && <Badge variant="secondary">Default</Badge>}
                    </span>
                    <span>{p.rate} GB/h</span>
                  </div>
                ))}
            </div>
          ))}
        </div>
      </div>
      <div className="group-section">
        <button className="activity-toggle" onClick={() => setHistory(!history)} aria-expanded={history}>
          <History /> Activity log <ChevronRight />
        </button>
        {history &&
          state.history?.map((item) => (
            <div key={item.id} className="setting-line">
              <div>
                <strong>
                  {item.action} · {item.actor}
                </strong>
                <p>{item.detail}</p>
              </div>
              <small>{shortDate(item.at)}</small>
            </div>
          ))}
      </div>
    </section>
  )
}
export function Account({
  state,
  mutate,
  signOut,
  install,
}: {
  state: State
  mutate: Mutate
  signOut: () => void
  install: boolean
}) {
  const [confirm, setConfirm] = useState(false)
  const [everywhere, setEverywhere] = useState(false)
  const [value, setValue] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  return (
    <section className="inside container-in account">
      <PageHead title="Account">{state.serverName}</PageHead>
      <div className="account-top">
        <span className="avatar">{initials(state.me.name)}</span>
        <div>
          <h2>{state.me.name}</h2>
          <p>
            {state.me.role === "admin" ? "Admin" : "User"} ·{" "}
            {state.demo ? "Demo account" : "Signed in with Plex"}
          </p>
        </div>
      </div>
      {state.me.access === "active" && (
        <div className="group-section">
          <div className="setting-line">
            <span>Storage limit</span>
            <strong>{describeSize(state.me.quota)}</strong>
          </div>
          <div className="setting-line">
            <span>Movies</span>
            <strong>{profileOf(state.profiles, state.me, "movie")?.name || "Unavailable"}</strong>
          </div>
          <div className="setting-line">
            <span>TV shows</span>
            <strong>{profileOf(state.profiles, state.me, "tv")?.name || "Unavailable"}</strong>
          </div>
        </div>
      )}
      <div className="group-section">
        {install && state.me.owner && (
          <Link className="setting-line" href="/install" prefetch={false}>
            <span>
              <Smartphone />
              Install on iPhone or iPad
            </span>
            <ArrowUpRight />
          </Link>
        )}
        <a className="setting-line" href="/privacy">
          <span>
            <ShieldCheck />
            Privacy
          </span>
          <ArrowUpRight />
        </a>
        <a className="setting-line" href="/support">
          <span>Help and support</span>
          <ArrowUpRight />
        </a>
        {state.demo ? (
          <Button
            variant="outline"
            onClick={async () => {
              try {
                await mutate("demo", {}, "Demo reset")
              } catch (e) {
                toast.error(errorText(e))
              }
            }}
          >
            <RotateCcw />
            Reset demo
          </Button>
        ) : (
          <>
            <button
              className="setting-line sign-out-all"
              onClick={() => {
                setError("")
                setEverywhere(true)
              }}
            >
              <span>
                <LogOut />
                Sign out on all devices
              </span>
              <ChevronRight />
            </button>
            <div className="between">
              <Button variant="secondary" onClick={signOut}>
                <LogOut />
                Sign out
              </Button>
              <button
                className="link-button danger-text"
                onClick={() => {
                  setValue("")
                  setError("")
                  setConfirm(true)
                }}
              >
                Delete account
              </button>
            </div>
          </>
        )}
      </div>
      {everywhere && (
        <Modal
          title="Sign out everywhere?"
          subtitle="All Reelspace sessions on this server will end, including this one. Your Plex sessions stay signed in."
          onClose={() => {
            if (!busy) setEverywhere(false)
          }}
        >
          <ErrorLine text={error} />
          <div className="actions">
            <Button variant="secondary" disabled={busy} onClick={() => setEverywhere(false)}>
              Cancel
            </Button>
            <Button
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                try {
                  await mutate("sign-out-all", {})
                  window.location.replace("/")
                } catch (e) {
                  setBusy(false)
                  setError(errorText(e))
                }
              }}
            >
              Sign out everywhere
            </Button>
          </div>
        </Modal>
      )}
      {confirm && (
        <Modal
          title="Delete your Reelspace account?"
          subtitle="This permanently removes your sessions, bookmarks and personal request history. Existing files stay on the server. Your Plex account is unaffected."
          onClose={() => {
            if (!busy) setConfirm(false)
          }}
        >
          <label className="field">
            Type DELETE to confirm
            <Input autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} />
          </label>
          <ErrorLine text={error} />
          <div className="actions">
            <Button variant="secondary" onClick={() => setConfirm(false)}>
              Cancel
            </Button>
            <Button
              disabled={busy || value !== "DELETE"}
              variant="destructive"
              onClick={async () => {
                setBusy(true)
                try {
                  await mutate("delete-account", { confirm: "DELETE" })
                  window.location.replace("/")
                } catch (e) {
                  setBusy(false)
                  setError(errorText(e))
                }
              }}
            >
              Delete account
            </Button>
          </div>
        </Modal>
      )}
    </section>
  )
}
