import { DatabaseSync, type SQLInputValue } from "node:sqlite"
import { createHash, randomBytes, randomUUID } from "node:crypto"
import { mkdirSync } from "node:fs"
import { dirname } from "node:path"
import {
  charging,
  commitment,
  cost,
  GB,
  sharedCost,
  type Entry,
  type Person,
  type State,
  type Profile,
  type Invite,
  type EventItem,
  type Media,
  type LibrarySummary,
  type LibraryTitle,
  type Volume,
  type Identity,
} from "../lib/model"
import { demoProfiles, demoSizes, sample } from "../lib/demo"
import { demand } from "./errors"
import type { Config } from "./config"
import { poolInfo, type Index } from "./inventory"
import { purgeCatalog } from "./catalog-retention"

export const day = 86400000
export const nonce = () => randomBytes(32).toString("base64url")
export const digest = (s: string) => createHash("sha256").update(s).digest("hex")
export type Room = {
  id: string
  capacity: number
  lastSync?: number
  error?: string
  profiles: Profile[]
  volumes?: { movie: number; tv: number }
  volume?: Volume
  library?: LibrarySummary
  automatic?: boolean
  inventoryError?: boolean
}
export type Actor = { room: string; id: string; sessionHash?: string }
export type Session = { actor: Actor; token: string }
export type SessionScope = "native" | `web:${string}`
const sessionHash = (scope: SessionScope, token: string) => digest(scope + ":" + token)
export type Pin = { id: number; client: string; invite?: string; expires: number; channel: "native" | "web" }
export type Grant = Pick<Person, "quota" | "movieProfile" | "tvProfile" | "autoApprove">
const json = JSON.stringify
const parse = <T>(s: unknown): T => JSON.parse(String(s))
const schema = `
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
PRAGMA secure_delete=ON;
PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, data TEXT NOT NULL, touched INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS members (
 id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE, account TEXT NOT NULL, data TEXT NOT NULL,
 UNIQUE(room,account)
);
CREATE TABLE IF NOT EXISTS sessions (
 hash TEXT PRIMARY KEY, person TEXT NOT NULL REFERENCES members ON DELETE CASCADE, expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS invites (
 id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE, creator TEXT NOT NULL REFERENCES members ON DELETE CASCADE,
 hash TEXT NOT NULL UNIQUE, data TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS pins (hash TEXT PRIMARY KEY, data TEXT NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS requests (
 id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE,
 media TEXT NOT NULL, active INTEGER NOT NULL, data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS claims (
 room TEXT NOT NULL, media TEXT NOT NULL, season INTEGER NOT NULL, request TEXT NOT NULL REFERENCES requests ON DELETE CASCADE,
 PRIMARY KEY(room,media,season)
);
CREATE INDEX IF NOT EXISTS room_requests ON requests(room);
CREATE TABLE IF NOT EXISTS inventory (
 room TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE,
 media TEXT NOT NULL, added INTEGER NOT NULL, data TEXT NOT NULL,
 PRIMARY KEY(room,media)
);
CREATE INDEX IF NOT EXISTS inventory_added ON inventory(room,added DESC);
CREATE TABLE IF NOT EXISTS holdings (
 room TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE, unit TEXT NOT NULL, data TEXT NOT NULL,
 PRIMARY KEY(room,unit)
);
CREATE TABLE IF NOT EXISTS removed_media (
 id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE,
 removed INTEGER NOT NULL, data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS removed_by_date ON removed_media(room,removed DESC);
CREATE TABLE IF NOT EXISTS saved (
 person TEXT NOT NULL REFERENCES members ON DELETE CASCADE, media TEXT NOT NULL, data TEXT NOT NULL,
 PRIMARY KEY(person,media)
);
CREATE TABLE IF NOT EXISTS events (
 id TEXT PRIMARY KEY, room TEXT NOT NULL REFERENCES rooms ON DELETE CASCADE,
 person TEXT NOT NULL, subject TEXT NOT NULL, at INTEGER NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, expires INTEGER NOT NULL);

`

/** All read/check/write sequences execute synchronously inside BEGIN IMMEDIATE.
 * Never hold a database lock while talking to another service. */
export class Store {
  readonly db: DatabaseSync
  private nextCleanup = 0
  private readonly cleanupPeriod = 3_600_000
  constructor(public config: Config) {
    if (config.db !== ":memory:") mkdirSync(dirname(config.db), { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(config.db)
    this.db.exec(schema)
    if (Number(this.one("PRAGMA user_version")?.user_version) < 2)
      this.transaction(() => {
        this.db.exec("DROP INDEX IF EXISTS active_title")
        for (const row of this.db.prepare("SELECT room,data FROM requests WHERE active=1").all()) {
          this.putEntry(String(row.room), parse<Entry>(row.data))
        }
        this.db.exec(
          "UPDATE members SET data=json_set(data,'$.revision',1) WHERE json_extract(data,'$.revision') IS NULL; PRAGMA user_version=2",
        )
      })
    this.cleanup()
    // An installed server may run for months without opening the app.
    if (config.live && config.db !== ":memory:") {
      const timer = setInterval(() => {
        if (!this.db.isOpen) return clearInterval(timer)
        try {
          this.maintain()
        } catch {
          console.warn("Reelspace will retry scheduled storage maintenance.")
        }
      }, this.cleanupPeriod)
      timer.unref()
    }
    if (config.live)
      this.transaction(() => {
        if (!this.one("SELECT id FROM rooms WHERE id='live'"))
          this.putRoom({ id: "live", capacity: config.pool, profiles: [] })
        // A change to the configured Plex account must also invalidate existing owner sessions.
        const priorOwners = this.all<Person>(
          "SELECT data FROM members WHERE room='live' AND account<>? AND json_extract(data,'$.owner')=1",
          config.owner,
        )
        for (const p of priorOwners) {
          this.putMember("live", { ...p, access: "paused", role: "user", owner: false, space: undefined })
          this.run("DELETE FROM sessions WHERE person=?", p.id)
          this.run("DELETE FROM invites WHERE creator=?", p.id)
          this.event({ id: "system", room: "live" }, "Owner changed", "Previous owner access paused", p.id)
        }
        if (priorOwners.length) this.run("DELETE FROM pins")
      })
  }
  run(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).run(...args)
  }
  one(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).get(...args)
  }
  all<T>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.db
      .prepare(sql)
      .all(...args)
      .map((r) => parse<T>(r.data))
  }
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE")
    try {
      const result = fn()
      if (result instanceof Promise) throw Error("Async operation in SQLite transaction")
      this.db.exec("COMMIT")
      return result
    } catch (e) {
      this.db.exec("ROLLBACK")
      throw e
    }
  }
  private maintain() {
    const now = Date.now()
    if (now >= this.nextCleanup || now < this.nextCleanup - this.cleanupPeriod) this.cleanup()
  }
  cleanup() {
    const now = Date.now()
    for (const table of ["sessions", "pins", "limits", "invites"])
      this.run("DELETE FROM " + table + " WHERE expires<=?", Date.now())
    this.run("DELETE FROM rooms WHERE id!='live' AND touched<?", Date.now() - 14 * day)
    const events = this.run("DELETE FROM events WHERE at<?", now - 90 * day)
    if (this.config.live) {
      const expired = this.transaction(() => purgeCatalog(this.db, now))
      if (expired || events.changes) this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)")
    }
    this.nextCleanup = now + this.cleanupPeriod
  }
  limit(key: string, n: number, period = 60000) {
    const now = Date.now()
    this.maintain()
    const r = this.one(
      `INSERT INTO limits(key,count,expires) VALUES (?,1,?)
      ON CONFLICT(key) DO UPDATE SET count=CASE WHEN expires<=? THEN 1 ELSE count+1 END,
      expires=CASE WHEN expires<=? THEN excluded.expires ELSE expires END RETURNING count`,
      digest(key),
      now + period,
      now,
      now,
    )
    demand(Number(r?.count) <= n, "Too many attempts. Wait a minute and try again.", 429, "rate")
  }
  room(id: string): Room {
    const r = this.one("SELECT data FROM rooms WHERE id=?", id)
    demand(r && (id === "live") === this.config.live, "Please sign in again.", 401)
    return parse(r.data)
  }
  putRoom(room: Room) {
    this.run(
      "INSERT INTO rooms VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data,touched=excluded.touched",
      room.id,
      json(room),
      Date.now(),
    )
  }
  putMember(room: string, p: Person) {
    demand(p.plexId, "Missing Plex account")
    const prior = this.one("SELECT data FROM members WHERE id=?", p.id)
    const revision = prior ? parse<Person>(prior.data).revision + 1 : 1
    this.run(
      "INSERT INTO members VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data WHERE room=excluded.room AND account=excluded.account",
      p.id,
      room,
      p.plexId,
      json({ ...p, revision, used: 0, reserved: 0 }),
    )
  }
  missingCatalog(after: string) {
    // One fetch per title across the saved list and every request. Rotate
    // past unavailable titles rather than blocking later records.
    return this.db
      .prepare(
        `
      SELECT media FROM (
        SELECT media FROM requests WHERE room='live' AND json_extract(data,'$.media.catalogMissing') IS NOT NULL
        UNION
        SELECT media FROM saved WHERE person IN (SELECT id FROM members WHERE room='live')
          AND json_extract(data,'$.catalogMissing') IS NOT NULL
        UNION
        SELECT json_extract(data,'$.media.id') AS media FROM removed_media WHERE room='live'
          AND json_extract(data,'$.media.catalogMissing')='artwork'
      ) ORDER BY media<=?, media LIMIT 12`,
      )
      .all(after)
      .map((row) => String(row.media))
  }
  restoreCatalog(media: Media) {
    // Replacing only still-missing fields makes a late network reply harmless
    // after an unsave, ownership transfer, deletion, or intervening sync.
    this.transaction(() => {
      this.run(
        `UPDATE saved SET data=? WHERE media=? AND json_extract(data,'$.catalogMissing')=1
        AND person IN (SELECT id FROM members WHERE room='live')`,
        json(media),
        media.id,
      )
      this.run(
        `UPDATE requests SET data=json_set(data,'$.media',json(?))
        WHERE room='live' AND media=? AND json_extract(data,'$.media.catalogMissing')=1`,
        json(media),
        media.id,
      )
      for (const table of ["saved", "requests", "removed_media"]) {
        const path = table === "saved" ? "$" : "$.media"
        const room =
          table === "saved" ? "person IN (SELECT id FROM members WHERE room='live')" : "room='live'"
        // Only the optional poster comes from the catalog here. Never replace
        // library titles, episode counts, file identities or removal dates.
        const patch = JSON.stringify({
          catalogMissing: null,
          poster: media.poster,
          artworkFetchedAt: media.poster ? media.catalogFetchedAt : undefined,
        })
        this.run(
          `UPDATE ${table} SET data=json_patch(data,?)
          WHERE ${room} AND json_extract(data,'${path}.id')=? AND json_extract(data,'${path}.catalogMissing')='artwork'`,
          table === "saved" ? patch : '{"media":' + patch + "}",
          media.id,
        )
      }
    })
  }
  entries(room: string) {
    return this.all<Entry>("SELECT data FROM requests WHERE room=?", room).sort(
      (a, b) => b.updated - a.updated,
    )
  }
  inventory(room: string, limit = -1) {
    return this.all<LibraryTitle>(
      "SELECT data FROM inventory WHERE room=? ORDER BY added DESC,media LIMIT ?",
      room,
      limit,
    )
  }
  title(room: string, media: string) {
    const row = this.one("SELECT data FROM inventory WHERE room=? AND media=?", room, media)
    if (row) return parse<LibraryTitle>(row.data)
  }
  // Called only inside the sync transaction. A failed scan leaves the last
  // complete set intact. No import creates a reservation, owner or request.
  replaceIndex(room: string, index: Index) {
    const old = new Set(
      this.db
        .prepare("SELECT media FROM inventory WHERE room=?")
        .all(room)
        .map((r) => String(r.media)),
    )
    const upsert = this.db.prepare(`INSERT INTO inventory VALUES(?,?,?,?)
      ON CONFLICT(room,media) DO UPDATE SET data=excluded.data,added=excluded.added
      WHERE inventory.data<>excluded.data`)
    for (const item of index.items) {
      upsert.run(room, item.media.id, item.added, json(item))
      old.delete(item.media.id)
    }
    for (const id of old) this.run("DELETE FROM inventory WHERE room=? AND media=?", room, id)
  }
  storage(room: string, entries = this.entries(room)) {
    const record = this.room(room)
    return poolInfo(this.config, record, entries, record.volume ? this.inventory(room) : [])
  }
  putEntry(room: string, r: Entry) {
    this.run(
      "INSERT INTO requests VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET active=excluded.active,data=excluded.data WHERE room=excluded.room",
      r.id,
      room,
      r.media.id,
      charging(r.status) || r.status === "shared" ? 1 : 0,
      json(r),
    )
    this.run("DELETE FROM claims WHERE request=?", r.id)
    if (charging(r.status) || r.status === "shared")
      for (const season of r.seasons.length ? r.seasons : [0]) {
        this.run("INSERT INTO claims VALUES(?,?,?,?)", room, r.media.id, season, r.id)
      }
  }
  entry(room: string, id: string) {
    const row = this.one("SELECT data FROM requests WHERE room=? AND id=?", room, id)
    demand(row, "Request not found.", 404)
    return parse<Entry>(row.data)
  }
  setTransfer(room: string, id: string, transfer: NonNullable<Entry["transfer"]>) {
    // Updating the progress display must not recreate claims, bump the
    // request timestamp used for verification, or write an activity event.
    this.run(
      "UPDATE requests SET data=json_set(data,'$.transfer',json(?)) WHERE room=? AND id=?",
      json(transfer),
      room,
      id,
    )
  }
  people(room: string, entries = this.entries(room)) {
    const people = this.all<Person>("SELECT data FROM members WHERE room=? ORDER BY rowid", room)
    const byId = new Map(people.map((p) => [p.id, p]))
    for (const e of entries) {
      const p = byId.get(e.ownerId)
      if (!p || !charging(e.status)) continue
      const actual = e.actual || 0
      p.used += actual
      p.reserved += Math.max(0, cost(e) - actual)
    }
    return people
  }
  actor(a: Actor, admin = false, allowPending = false) {
    // Recheck at the point of use. An earlier authentication may have preceded
    // a slow provider lookup, sign-out, expiration or a role change.
    if (a.sessionHash)
      demand(
        this.one(
          "SELECT 1 FROM sessions WHERE hash=? AND person=? AND expires>?",
          a.sessionHash,
          a.id,
          Date.now(),
        ),
        "Please sign in again.",
        401,
        "signed_out",
      )
    const row = this.one("SELECT data FROM members WHERE id=? AND room=?", a.id, a.room)
    demand(row && this.config.live === (a.room === "live"), "Please sign in again.", 401, "signed_out")
    const p = parse<Person>(row.data)
    demand(p.access !== "paused", "Access paused. Contact the server admin.", 403, "paused")
    demand(
      p.access === "active" || allowPending,
      "An admin needs to approve your access first.",
      403,
      "pending",
    )
    demand(!admin || p.role === "admin", "This action requires an administrator.", 403, "forbidden")
    return p
  }
  invites(room: string) {
    return this.all<Invite>(
      "SELECT data FROM invites WHERE room=? AND expires>? ORDER BY rowid DESC",
      room,
      Date.now(),
    )
  }
  event(a: Actor, action: string, detail: string, subject = a.id) {
    this.run(
      "INSERT INTO events VALUES(?,?,?,?,?,?,?)",
      randomUUID(),
      a.room,
      a.id,
      subject,
      Date.now(),
      action,
      detail,
    )
  }
  state(a: Actor): State {
    const room = this.room(a.room)
    const who = this.actor(a, false, true)
    const active = who.access === "active"
    const entries = active ? this.entries(a.room) : []
    const people = active ? this.people(a.room, entries) : [who]
    const me = people.find((p) => p.id === a.id)!
    const admin = active && me.role === "admin"
    if (!this.config.live) {
      // The sample transfer is local. It waits for the demo admin to finish
      // importing so a walkthrough never races a real service or timer.
      for (const e of entries) {
        if (e.status !== "queued" || !e.approvedAt) continue
        const importing = Date.now() - e.approvedAt >= 15_000
        e.transfer = {
          stage: importing ? "importing" : "downloading",
          checkedAt: Date.now(),
          jobs: 1,
          total: e.estimate,
          received: importing ? e.estimate : Math.floor(e.estimate * 0.64),
        }
      }
    }
    const availability: State["availability"] = {}
    const seasonAvailability: State["seasonAvailability"] = {}
    const seriesProfiles: State["seriesProfiles"] = {}
    const inventory = active && room.library ? this.inventory(a.room) : []
    for (const item of inventory) {
      const media = item.media
      availability[media.id] = media.external || "available"
      if (media.kind === "tv") {
        if (item.profileId) seriesProfiles[media.id] = item.profileId
        seasonAvailability[media.id] = Object.fromEntries(
          (media.seasons || []).map((s) => [s.number, s.external || "available"]),
        )
      }
    }
    for (const e of entries) {
      if (!charging(e.status) && e.status !== "shared") continue
      const key = e.media.id
      const status =
        ["ready", "removal", "shared"].includes(e.status) && !e.sharedPending ? "available" : "requested"
      if (e.media.kind === "movie") {
        availability[key] ??= status
        continue
      }
      const seasons = (seasonAvailability[key] ??= {})
      if (e.profileId) seriesProfiles[key] ??= e.profileId
      for (const n of e.seasons) seasons[String(n)] ??= status
      const all = e.media.seasons || []
      const statuses = all.map((s) => seasons[s.number] || s.external)
      availability[key] =
        all.length && statuses.every((s) => s === "available")
          ? "available"
          : statuses.some((s) => s === "available" || s === "partial")
            ? "partial"
            : "requested"
    }
    const state: State = {
      seasonAvailability,
      seriesProfiles,
      demo: !this.config.live,
      serverName: this.config.name,
      library: active ? room.library : undefined,
      diskFormats:
        active && room.library?.diskOnly
          ? Object.fromEntries(
              inventory.filter((i) => i.media.diskFormat).map((i) => [i.media.id, i.media.diskFormat!]),
            )
          : undefined,
      me: !admin && this.config.live && !this.config.writes ? { ...me, autoApprove: false } : me,
      profiles: active ? room.profiles : [],
      entries: admin ? entries : entries.filter((e) => e.ownerId === me.id),
      availability,
      saved: active
        ? this.all<Media>("SELECT data FROM saved WHERE person=? ORDER BY rowid DESC", me.id)
        : [],
    }
    if (admin) {
      const names = new Map(people.map((p) => [p.id, p.name]))
      state.users = people
      state.invites = this.invites(a.room)
      state.history = this.db
        .prepare("SELECT * FROM events WHERE room=? ORDER BY at DESC,rowid DESC LIMIT 100")
        .all(a.room)
        .map(
          (r) =>
            ({
              id: r.id,
              at: r.at,
              actor: names.get(String(r.person)) || "Server",
              action: r.action,
              detail: r.detail,
            }) as EventItem,
        )
      state.server = {
        ...poolInfo(this.config, room, entries, inventory),
        allocated: people.reduce((n, p) => n + p.quota, 0) + state.invites.reduce((n, i) => n + i.quota, 0),
        overage: people.reduce((n, p) => n + commitment(p) - p.quota, 0),
        used: people.reduce((n, p) => n + p.used, 0),
        reserved: people.reduce((n, p) => n + p.reserved, 0),
        shared: entries.reduce((n, e) => n + sharedCost(e), 0),
        writes: !this.config.live || this.config.writes,
        services: this.config.live
          ? ["Plex", this.config.direct ? "TMDB" : "Overseerr", "Radarr", "Sonarr"]
          : ["Demo library"],
        lastSync: room.lastSync,
        error: room.error,
        safetyGB: this.config.safetyGB,
        volumes: room.volumes,
        outstanding: entries.reduce((v, e) => v + Math.max(0, cost(e) + sharedCost(e) - (e.actual || 0)), 0),
      }
    }
    if (active && room.error)
      state.warning = "Sync is delayed. New requests will be checked again before approval."
    return state
  }
  session(a: Actor, scope: SessionScope, previous?: string): Session {
    this.actor(a, false, true)
    if (previous) this.signOut(previous, scope)
    const token = nonce()
    this.run(
      "INSERT INTO sessions VALUES(?,?,?)",
      sessionHash(scope, token),
      a.id,
      Date.now() + (this.config.live ? 14 : 7) * day,
    )
    this.run("UPDATE rooms SET touched=? WHERE id=?", Date.now(), a.room)
    return { actor: { ...a, sessionHash: sessionHash(scope, token) }, token }
  }
  authenticate(token: string | undefined, scope: SessionScope): Actor {
    demand(token, "Please sign in with Plex.", 401, "signed_out")
    const proof = sessionHash(scope, token)
    const row = this.one(
      "SELECT room,person FROM sessions JOIN members ON members.id=sessions.person WHERE hash=? AND expires>?",
      proof,
      Date.now(),
    )
    demand(row, "Please sign in with Plex.", 401, "signed_out")
    const a = { id: String(row.person), room: String(row.room), sessionHash: proof }
    this.actor(a, false, true)
    return a
  }
  signOut(token: string, scope: SessionScope) {
    this.run("DELETE FROM sessions WHERE hash=?", sessionHash(scope, token))
  }
  startPin(key: string, pin: Pin) {
    this.run("INSERT INTO pins VALUES(?,?,?)", digest(key), json(pin), pin.expires)
  }
  getPin(key: string): Pin {
    const r = this.one("SELECT data FROM pins WHERE hash=? AND expires>?", digest(key), Date.now())
    demand(r, "This sign-in expired. Try Plex again.", 410, "expired")
    return parse(r.data)
  }
  login(key: string, identity: Identity, previous?: string): Session {
    demand(this.config.live, "Plex sign-in is disabled in the demo.", 403)
    return this.transaction(() => {
      const pin = this.getPin(key)
      this.run("DELETE FROM pins WHERE hash=?", digest(key))
      const room = this.room("live")
      const people = this.people(room.id)
      const existing = people.find((u) => u.plexId === identity.id)
      const owner = identity.id === this.config.owner
      demand(
        owner || existing?.access !== "paused",
        "Your access is paused. Contact the server admin.",
        403,
        "paused",
      )
      const user: Person = existing
        ? { ...existing }
        : {
            revision: 1,
            id: randomUUID(),
            name: identity.name,
            plexId: identity.id,
            role: "user",
            owner: false,
            access: "pending",
            quota: 0,
            used: 0,
            reserved: 0,
            movieProfile: 0,
            tvProfile: 0,
          }
      const a = { id: user.id, room: room.id }
      user.name = identity.name
      if (pin.invite) {
        const row = this.one(
          "SELECT data FROM invites WHERE room=? AND hash=? AND expires>?",
          room.id,
          pin.invite,
          Date.now(),
        )
        demand(
          row,
          "This invite expired or was already used. Sign in without it to ask for access.",
          410,
          "expired",
        )
        const invite = parse<Invite>(row.data)
        demand(
          identity.email?.trim().toLowerCase() === invite.email,
          "Sign in with the Plex account that was invited.",
          403,
          "wrong_account",
        )
        this.run("DELETE FROM invites WHERE id=?", invite.id)
        if (!owner && user.access === "pending") {
          Object.assign(user, {
            quota: invite.quota,
            movieProfile: invite.movieProfile,
            tvProfile: invite.tvProfile,
            autoApprove: invite.autoApprove,
            access: "active",
          })
          this.event(a, "Joined by invitation", user.name)
        } else {
          this.event(a, "Unused invitation released", "Existing membership kept")
        }
      }
      if (owner) {
        if (!existing || !user.owner) {
          const allocated =
            people.filter((p) => p.id !== user.id).reduce((sum, p) => sum + commitment(p), 0) +
            this.invites(room.id).reduce((sum, i) => sum + i.quota, 0) +
            this.entries(room.id).reduce((sum, e) => sum + sharedCost(e), 0)
          user.quota = user.quota || Math.min(this.config.ownerQuota, Math.max(0, room.capacity - allocated))
          user.movieProfile ||= room.profiles.find((p) => p.kind === "movie" && p.preferred)?.id || 0
          user.tvProfile ||= room.profiles.find((p) => p.kind === "tv" && p.preferred)?.id || 0
          delete user.space
        }
        user.role = "admin"
        user.owner = true
        user.access = "active"
      }
      if (!existing || JSON.stringify(existing) !== JSON.stringify(user)) this.putMember(room.id, user)
      if (!existing && !pin.invite) this.event(a, owner ? "Owner signed in" : "Requested access", user.name)
      return this.session(a, pin.channel === "native" ? "native" : `web:${pin.client}`, previous)
    })
  }
  demo(scope: SessionScope = "web:preview", previous?: string) {
    demand(!this.config.live, "Demo access is disabled.", 403)
    return this.transaction(() => {
      const room = randomUUID()
      this.putRoom({ id: room, capacity: 1500 * GB, profiles: demoProfiles, lastSync: Date.now() })
      const ids = [randomUUID(), randomUUID(), randomUUID()]
      ;["Alex Morgan", "Jamie Chen", "Sam Rivera"].forEach((name, i) =>
        this.putMember(room, {
          id: ids[i],
          revision: 1,
          name,
          plexId: "demo-" + i,
          role: i === 0 ? "admin" : "user",
          owner: i === 0,
          access: "active",
          quota: [250, 100, 150][i] * GB,
          movieProfile: i === 2 ? 5 : 4,
          tvProfile: 4,
          used: 0,
          reserved: 0,
        }),
      )
      const rows: [string, number, Entry["status"], number, number[]?][] = [
        ["wildland", 0, "ready", 8.6],
        ["wake", 0, "ready", 58.2, [1, 2]],
        ["cadence", 0, "ready", 13.4],
        ["signal", 0, "ready", 47.8, [1, 2]],
        ["golden", 0, "queued", 21.5, [1]],
        ["ferryman", 0, "pending", 9.2],
        ["ward", 1, "ready", 91, [1, 2]],
        ["salt", 1, "pending", 8.9],
        ["kings", 2, "ready", 61, [1, 2, 3]],
      ]
      rows.forEach(([key, i, status, size, seasons], index) => {
        const media = sample(key),
          created = Date.now() - (rows.length - index) * day
        const actual = Math.round(size * GB)
        this.putEntry(room, {
          id: randomUUID(),
          ownerId: ids[i],
          media,
          seasons: seasons || [],
          profileId: 4,
          profileName: "HD-1080p",
          estimate: actual,
          actual: status === "ready" ? actual : undefined,
          seasonBytes: status === "ready" ? demoSizes(seasons || [], actual) : undefined,
          status,
          created,
          updated: created,
          transfer:
            status === "queued"
              ? {
                  stage: "downloading",
                  checkedAt: Date.now(),
                  jobs: 1,
                  total: actual,
                  received: Math.round(actual * 0.64),
                }
              : undefined,
        })
      })
      this.run("INSERT INTO saved VALUES(?,?,?)", ids[0], "night", json(sample("night")))
      this.event({ room, id: ids[1] }, "Requested", "Salt")
      return this.session({ room, id: ids[0] }, scope, previous)
    })
  }
}
