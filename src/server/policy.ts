import { randomUUID } from "node:crypto"
import { recordScan, priorSeasons } from "./retention"
import { canChooseSeasons, namesForSeasons } from "../lib/model"
import { demoSizes } from "../lib/demo"
import {
  charging,
  commitment,
  cost,
  describeSize,
  estimate,
  GB,
  profileOf,
  remaining,
  freeSeasons,
  sharedCost,
  unassigned,
  type Decision,
  type Entry,
  type Kind,
  type Media,
  type Profile,
  type Role,
  type Access,
} from "../lib/model"
import { demand, Problem } from "./errors"
import { day, digest, nonce, Store, type Actor, type Grant } from "./store"
import { MediaServices, type Routing } from "./media"
import { selectedBytes, type QueueItem } from "./inventory"
import { tracking, transferFor } from "./transfers"
import { previousRemovals, selectedRecovery, recoveryCommand } from "./reacquire"

export type Change = { revision: number; id: string; access: Access; role: Role } & Grant
type Assignment = {
  id: string
  person: string
  revision: number
  seasons: number[]
  bytes: number
  quota?: number
}
type SpaceCommand =
  | { decision: "ask"; quota: number; message?: string }
  | { decision: "withdraw" | "dismiss" | "grant"; id: string }
  | { decision: "decline"; id: string; reply?: string }
function checkGrant(grant: Grant, profiles: Profile[]) {
  demand(
    Number.isSafeInteger(grant.quota) && grant.quota >= GB && grant.quota <= 5_000_000 * GB,
    "Enter a valid storage limit.",
  )
  demand(
    profileOf(profiles, grant, "movie") && profileOf(profiles, grant, "tv"),
    "Pick current Radarr and Sonarr profiles.",
    409,
    "profile",
  )
}
function checkSeasons(media: Media, numbers: number[]) {
  if (media.kind === "movie") demand(!numbers.length, "Movies cannot have seasons.")
  else {
    demand(
      numbers.length > 0 && new Set(numbers).size === numbers.length,
      "Choose at least one season, with no duplicates.",
    )
    demand(
      numbers.every((n) => media.seasons?.some((s) => s.number === n && s.episodes > 0)),
      "One of these seasons is unavailable. Check the season list.",
      409,
      "season",
    )
  }
}
function canFit(available: number, needed: number) {
  demand(
    available >= needed,
    "Free " + describeSize(needed - available, true) + " in Storage or ask your admin for more space.",
    409,
    "quota",
  )
}

export class Library {
  constructor(
    public store: Store,
    public media: MediaServices,
  ) {}
  private checkInventory(room: string) {
    if (!this.store.config.inventoryUrl) return
    const record = this.store.room(room)
    demand(
      record.volume &&
        !record.inventoryError &&
        !record.volume.missing &&
        Date.now() - (record.library?.updated || 0) < 180000,
      "Sync the Plex library and check the media drive before allocating more space.",
      503,
      "inventory",
    )
  }
  private checkPool(a: Actor, change: number) {
    const { server } = this.store.state(a)
    demand(server, "Administrator access required.", 403)
    if (change > 0) this.checkInventory(a.room)
    demand(
      change <= 0 || change <= unassigned(server),
      "This exceeds the available storage. Free space or reduce another limit.",
      409,
      "pool",
    )
  }
  private checkPhysical(a: Actor, route: Routing, additional: number, plexFree?: number) {
    if (!this.store.config.live) return
    this.checkInventory(a.room)
    const entries = this.store.entries(a.room)
    const { capacity, volume } = this.store.storage(a.room, entries)
    const charged = entries.reduce((v, e) => v + cost(e) + sharedCost(e), 0)
    demand(
      charged + additional <= capacity,
      "The storage pool is full. Ask the admin to review imported sizes or increase the pool.",
      409,
      "pool",
    )
    const pending = entries.reduce((v, e) => v + Math.max(0, cost(e) + sharedCost(e) - (e.actual || 0)), 0)
    demand(
      Math.min(route.free, plexFree ?? Infinity) >=
        this.store.config.safetyGB * GB + pending + additional + (volume?.externalPending || 0),
      "The media server is low on space. Ask the admin to check the library volume.",
      409,
      "disk",
    )
  }
  pool(a: Actor, capacity?: number) {
    this.store.transaction(() => {
      this.store.actor(a, true)
      const room = this.store.room(a.room)
      const { server } = this.store.state(a)
      demand(server, "Administrator access required.", 403)
      this.checkInventory(a.room)
      demand(
        capacity !== undefined || server.volume,
        "Connect the Plex volume to use automatic sizing.",
        409,
        "pool",
      )
      demand(
        !server.volume || !capacity || capacity <= server.volume.ceiling,
        "This exceeds the measured capacity after the safety reserve.",
        409,
        "pool",
      )
      demand(
        !capacity || capacity >= server.capacity - unassigned(server),
        "The pool must cover member limits, invitations and shared storage.",
        409,
        "pool",
      )
      room.automatic = capacity === undefined
      if (capacity !== undefined) room.capacity = capacity
      this.store.putRoom(room)
      this.store.event(
        a,
        "Changed storage pool",
        capacity ? describeSize(capacity) : "Use available disk space",
      )
    })
  }
  assign(a: Actor, change: Assignment) {
    this.store.transaction(() => {
      this.store.actor(a, true)
      this.checkInventory(a.room)
      const item = this.store.title(a.room, change.id)
      demand(
        this.store.config.inventoryUrl && item && !item.linked,
        "This title can’t be assigned. Check the library and sync again.",
        409,
        "inventory",
      )
      const { media } = item
      const person = this.store.people(a.room).find((p) => p.id === change.person)
      demand(person && person.access === "active", "Choose an active member.", 409, "member")
      demand(person.revision === change.revision, "This member changed. Review the new limit.", 409, "stale")
      checkSeasons(media, change.seasons)
      const seasons = change.seasons.slice().sort((a, b) => a - b)
      for (const n of seasons.length ? seasons : [0]) {
        demand(
          !this.store.one("SELECT 1 FROM claims WHERE room=? AND media=? AND season=?", a.room, media.id, n),
          "This selection already has an owner or request.",
          409,
          "duplicate",
        )
      }
      const amount = selectedBytes(item, seasons)
      demand(
        amount > 0 && amount === change.bytes,
        "The stored size changed. Review the new size.",
        409,
        "stale",
      )
      const before = unassigned(this.store.state(a).server!)
      if (change.quota !== undefined) {
        const required = Math.ceil((person.used + person.reserved + amount) / GB) * GB
        demand(
          required === change.quota && change.quota > person.quota,
          "The member’s required limit changed. Check the new total.",
          409,
          "stale",
        )
        person.quota = change.quota
        if (person.space?.status === "pending" && person.quota >= person.space.quota)
          person.space = { ...person.space, status: "granted" }
        this.store.putMember(a.room, person)
      }
      canFit(remaining(person), amount)
      const now = Date.now()
      const entry: Entry = {
        id: randomUUID(),
        media,
        ownerId: person.id,
        origin: "plex",
        status: "ready",
        profileId: item.profileId || 0,
        profileName: item.profileName || "Existing Plex file",
        actual: amount,
        estimate: amount,
        seasons,
        seasonBytes: seasons.length
          ? Object.fromEntries(
              item.seasons.filter((s) => seasons.includes(s.number)).map((s) => [s.number, s.bytes]),
            )
          : undefined,
        created: now,
        updated: now,
      }
      this.store.putEntry(a.room, entry)
      demand(
        unassigned(this.store.state(a).server!) >= Math.min(0, before),
        "There isn’t enough room in the storage pool for the new limit.",
        409,
        "pool",
      )
      this.store.event(
        a,
        "Assigned existing media",
        person.name +
          " · " +
          media.title +
          " · " +
          describeSize(amount) +
          " · " +
          describeSize(person.quota) +
          " limit",
        person.id,
      )
    })
  }
  invite(a: Actor, email: string, grant: Grant) {
    return this.store.transaction(() => {
      this.store.actor(a, true)
      const room = this.store.room(a.room)
      checkGrant(grant, room.profiles)
      this.checkPool(a, grant.quota)
      demand(
        !this.store.invites(a.room).some((i) => i.email === email),
        "This email already has an invitation. Revoke it before sending another.",
        409,
        "duplicate",
      )
      const code = nonce()
      const invite = { ...grant, id: randomUUID(), email, expires: Date.now() + 7 * day }
      this.store.run(
        "INSERT INTO invites VALUES(?,?,?,?,?,?)",
        invite.id,
        a.room,
        a.id,
        digest(code),
        JSON.stringify(invite),
        invite.expires,
      )
      this.store.event(
        a,
        "Created invitation",
        describeSize(grant.quota) + (grant.autoApprove ? " · Auto-approval on" : ""),
      )
      return code
    })
  }
  revoke(a: Actor, id: string) {
    this.store.transaction(() => {
      this.store.actor(a, true)
      demand(
        this.store.run("DELETE FROM invites WHERE id=? AND room=?", id, a.room).changes,
        "Invitation not found.",
        404,
      )
      this.store.event(a, "Revoked invitation", "Storage released")
    })
  }
  async add(a: Actor, plexId: string, grant: Grant) {
    this.store.actor(a, true)
    const person = (await this.media.directory()).find((u) => u.plexId === plexId)
    demand(
      person && person.plexId !== this.store.config.owner,
      "Choose a member from the Plex directory.",
      404,
    )
    this.store.transaction(() => {
      this.store.actor(a, true)
      checkGrant(grant, this.store.room(a.room).profiles)
      demand(
        !this.store.people(a.room).some((p) => p.plexId === plexId),
        "This account already appears in People.",
        409,
        "duplicate",
      )
      this.checkPool(a, grant.quota)
      const id = randomUUID()
      this.store.putMember(a.room, {
        ...person,
        ...grant,
        id,
        revision: 1,
        role: "user",
        access: "active",
        used: 0,
        reserved: 0,
        owner: false,
      })
      this.store.event(a, "Added member", person.name + " · " + describeSize(grant.quota), id)
      if (grant.autoApprove) this.store.event(a, "Enabled auto-approval", person.name, id)
    })
  }
  private revokeAccess(personId: string) {
    this.store.run("DELETE FROM sessions WHERE person=?", personId)
    this.store.run("DELETE FROM invites WHERE creator=?", personId)
  }
  // Revocation cannot depend on an unassigned quota or a working media service.
  pause(a: Actor, id: string, revision: number) {
    this.store.transaction(() => {
      this.store.actor(a, true)
      const person = this.store.people(a.room).find((p) => p.id === id)
      demand(person, "Member not found.", 404)
      demand(!person.owner && a.id !== person.id, "You can’t pause the owner or yourself.", 409)
      demand(
        person.revision === revision && person.access !== "paused",
        "This account changed. Refresh before pausing access.",
        409,
        "stale",
      )
      this.store.putMember(a.room, { ...person, access: "paused", space: undefined, autoApprove: false })
      this.revokeAccess(person.id)
      this.store.event(a, "Paused access", person.name, person.id)
    })
  }
  update(a: Actor, change: Change) {
    this.store.transaction(() => {
      this.store.actor(a, true)
      const person = this.store.people(a.room).find((p) => p.id === change.id)
      demand(person, "Member not found.", 404)
      demand(
        person.revision === change.revision,
        "Another admin changed this account. Close this form and reopen the member to see the latest settings.",
        409,
        "stale",
      )
      demand(
        !(person.owner || a.id === person.id) || (change.role === "admin" && change.access === "active"),
        "You can’t suspend or demote the owner or yourself.",
        409,
      )
      demand(change.access !== "pending", "Choose whether to allow or pause access.")
      checkGrant(change, this.store.room(a.room).profiles)
      if (person.quota !== change.quota) {
        this.checkPool(a, change.quota - commitment(person))
        demand(
          change.quota >= person.used + person.reserved || change.quota > person.quota,
          "The new limit must cover stored and reserved media.",
          409,
          "quota",
        )
      }
      const pending = this.store
        .entries(a.room)
        .filter((e) => e.ownerId === person.id && e.status === "pending")
      demand(
        !pending.some(
          (e) =>
            change.role !== "admin" &&
            profileOf(this.store.room(a.room).profiles, change, e.media.kind)?.id !== e.profileId,
        ),
        "Resolve pending requests before changing their profile.",
        409,
        "profile",
      )
      if (change.access === "paused" || change.role === "admin") delete person.space
      else if (person.space?.status === "pending" && change.quota >= person.space.quota) {
        person.space = { ...person.space, status: "granted" }
      }
      // Older clients do not send this preference. Pausing always revokes it.
      const autoApprove = change.access === "active" && (change.autoApprove ?? person.autoApprove ?? false)
      this.store.putMember(a.room, { ...person, ...change, autoApprove })
      if (autoApprove !== !!person.autoApprove)
        this.store.event(
          a,
          autoApprove ? "Enabled auto-approval" : "Disabled auto-approval",
          person.name,
          person.id,
        )
      if (change.access === "paused" || (change.role !== person.role && change.role !== "admin"))
        this.revokeAccess(person.id)
      else if (change.role !== person.role) this.store.run("DELETE FROM sessions WHERE person=?", person.id)
      this.store.event(
        a,
        change.access === "paused" ? "Paused access" : "Updated member",
        person.name + " · " + describeSize(change.quota) + " · " + change.role,
        person.id,
      )
    })
  }
  space(a: Actor, command: SpaceCommand) {
    this.store.transaction(() => {
      const review = command.decision === "grant" || command.decision === "decline"
      const actor = this.store.actor(a, review)
      const people = this.store.people(a.room)
      if (command.decision === "ask") {
        demand(actor.role === "user", "Manage administrator limits in People.", 403)
        const person = people.find((p) => p.id === a.id)!
        demand(
          person.space?.status !== "pending",
          "You already have a storage request. Withdraw it before asking again.",
          409,
          "duplicate",
        )
        demand(
          command.quota > person.quota && command.quota >= person.used + person.reserved,
          "Choose a larger total that covers your stored and reserved media.",
          409,
          "quota",
        )
        person.space = {
          id: randomUUID(),
          created: Date.now(),
          quota: command.quota,
          message: command.message || undefined,
          status: "pending",
        }
        this.store.putMember(a.room, person)
        this.store.event(a, "Requested more space", describeSize(command.quota) + " total")
        return
      }
      const owner = people.find((p) => p.space?.id === command.id && (review || p.id === a.id))
      demand(owner?.space, "This storage request is no longer available.", 404)
      const request = owner.space
      demand(
        (request.status === "pending") !== (command.decision === "dismiss"),
        "This storage request has already changed.",
        409,
        "stale",
      )
      if (command.decision === "withdraw" || command.decision === "dismiss") {
        if (command.decision === "withdraw")
          this.store.event(a, "Withdrew storage request", describeSize(request.quota))
        delete owner.space
      } else if (command.decision === "grant") {
        demand(
          owner.access === "active" && owner.role === "user" && request.quota > owner.quota,
          "This member’s settings changed. Refresh before reviewing.",
          409,
          "stale",
        )
        this.checkPool(a, request.quota - commitment(owner))
        owner.quota = request.quota
        request.status = "granted"
        this.store.event(a, "Granted more space", owner.name + " · " + describeSize(request.quota), owner.id)
      } else if (command.decision === "decline") {
        request.status = "declined"
        request.reply = command.reply || undefined
        this.store.event(
          a,
          "Declined storage request",
          owner.name + " · " + describeSize(request.quota),
          owner.id,
        )
      }
      this.store.putMember(a.room, owner)
    })
  }
  deleteAccount(a: Actor) {
    this.store.transaction(() => {
      this.store.actor(a, false, true)
      for (const e of this.store.entries(a.room).filter((e) => e.ownerId === a.id)) {
        if ((!charging(e.status) && e.status !== "shared") || e.status === "pending") {
          this.store.run("DELETE FROM requests WHERE id=?", e.id)
        } else {
          this.store.putEntry(a.room, {
            ...e,
            ownerId: "",
            status: "shared",
            sharedPending: e.status === "shared" ? e.sharedPending : !["ready", "removal"].includes(e.status),
            note: undefined,
            updated: Date.now(),
          })
        }
      }
      this.store.run("DELETE FROM events WHERE room=? AND (person=? OR subject=?)", a.room, a.id, a.id)
      this.store.run("DELETE FROM members WHERE room=? AND id=?", a.room, a.id)
    })
  }
  async save(a: Actor, id: string, saved: boolean) {
    this.store.actor(a)
    const local = saved ? this.store.title(a.room, id)?.media : undefined
    const media = local ? { ...local, localMetadata: true } : saved ? await this.media.detail(id) : null
    this.store.transaction(() => {
      this.store.actor(a)
      if (!media) this.store.run("DELETE FROM saved WHERE person=? AND media=?", a.id, id)
      else {
        demand(
          Number(this.store.one("SELECT COUNT(*) AS n FROM saved WHERE person=?", a.id)?.n) < 500,
          "Your saved list is full. Remove a title first.",
          409,
        )
        this.store.run("INSERT OR IGNORE INTO saved VALUES(?,?,?)", a.id, id, JSON.stringify(media))
      }
    })
  }
  async request(a: Actor, id: string, numbers: number[], profileId: number, quoted: number) {
    this.store.actor(a)
    if (this.store.config.live) await this.refresh(a)
    const [{ media, plan }, route] = await Promise.all([
      this.media.selection(id, previousRemovals(this.store, a, id)),
      this.store.config.live ? this.media.routing(id.startsWith("movie-") ? "movie" : "tv") : undefined,
    ])
    const routing = route || (await this.media.routing(media.kind))
    checkSeasons(media, numbers)
    const reacquire = selectedRecovery(media, numbers)
    if (reacquire) {
      demand(plan, "This title needs a new library check.", 409, "stale")
      recoveryCommand(plan, media, numbers, profileId, routing.folder)
    }
    const [check, plexFree] = await Promise.all([
      reacquire ? { exists: false, profileId: plan?.profileId } : this.media.inspect(media, numbers),
      this.media.ensureAbsent(media, numbers),
    ])
    demand(
      (!media.external || media.kind === "tv") && !check.exists,
      "This title is already available or being processed. No storage was charged.",
      409,
      "duplicate",
    )
    const saved = this.store.transaction(() => {
      this.store.actor(a)
      if (reacquire) {
        this.checkInventory(a.room)
        const allowed = previousRemovals(this.store, a, id)
        demand(
          (numbers.length ? numbers : [0]).every((n) => allowed.some((p) => (p.season ?? 0) === n)),
          "This title needs a new library check.",
          409,
          "stale",
        )
      }
      const state = this.store.state(a)
      if (media.kind === "movie")
        demand(
          !state.availability[id],
          "Someone has already requested this title. No extra storage was charged.",
          409,
          "duplicate",
        )
      else {
        const free = freeSeasons(media, state)
        demand(
          numbers.every((n) => free.some((s) => s.number === n)),
          "One of those seasons is already requested or available. Reopen the series to check.",
          409,
          "duplicate",
        )
        const current = state.seriesProfiles[id] || check.profileId
        demand(
          !current || current === profileId,
          "Another season uses a different Sonarr profile. Ask your admin to match it.",
          409,
          "profile",
        )
      }
      const profile =
        state.me.role === "admin"
          ? routing.profiles.find((p) => p.id === profileId)
          : profileOf(routing.profiles, state.me, media.kind)
      demand(
        profile &&
          profile.id === profileId &&
          state.profiles.some((p) => p.kind === media.kind && p.id === profile.id && p.name === profile.name),
        "Your quality profile has changed. Refresh and try again.",
        409,
        "profile",
      )
      const size = estimate(media, profile, numbers)
      demand(
        size === quoted && Number.isSafeInteger(size) && size > 0,
        "The size estimate changed. Reopen this title to review it.",
        409,
        "estimate",
      )
      canFit(remaining(state.me), size)
      this.checkPhysical(a, routing, size, plexFree)
      const entry: Entry = {
        id: randomUUID(),
        media,
        ownerId: a.id,
        reacquire: reacquire || undefined,
        seasons: numbers.slice().sort((l, r) => l - r),
        estimate: size,
        profileId: profile.id,
        profileName: profile.name,
        status: "pending",
        created: Date.now(),
        updated: Date.now(),
      }
      this.store.putEntry(a.room, entry)
      this.store.event(a, reacquire ? "Requested again" : "Requested", media.title)
      // Never send an archived search, existing pending request, or a read-only
      // reservation automatically. Only the server can choose this path.
      const auto = state.me.autoApprove && !reacquire && (!this.store.config.live || this.store.config.writes)
      return { entry, auto }
    })
    if (!saved.auto) return saved.entry
    try {
      return await this.approve(a, saved.entry, true)
    } catch {
      // The reservation already succeeded. A failed preflight needs admin review,
      // not another submission. Never retry an uncertain delivery.
      return this.store.transaction(() => {
        const current = this.store.entry(a.room, saved.entry.id)
        if (current.status !== "pending") return current
        return this.commit(a, current, "pending", "Auto-approval needs review", {
          note: "Automatic approval stopped before delivery. An admin can review this request.",
        })
      })
    }
  }

  private commit(a: Actor, e: Entry, status: Entry["status"], action: string, extra: Partial<Entry> = {}) {
    const updated = { ...e, ...extra, status, updated: Date.now() }
    if (!tracking(updated)) delete updated.transfer
    this.store.putEntry(a.room, updated)
    this.store.event(a, action, e.media.title, e.ownerId)
    return updated
  }
  private removeSeasons(a: Actor, e: Entry, numbers: number[]) {
    demand(
      e.media.kind === "tv" &&
        numbers.length > 0 &&
        new Set(numbers).size === numbers.length &&
        numbers.every((n) => e.seasons.includes(n)),
      "Choose only seasons from this request.",
      409,
      "season",
    )
    if (numbers.length === e.seasons.length) return this.commit(a, e, "removal", "Requested removal")
    demand(
      canChooseSeasons(e),
      "Sync the library to check each season’s size before splitting this request.",
      409,
      "stale",
    )
    const removing = e.seasons.filter((n) => numbers.includes(n))
    const keeping = e.seasons.filter((n) => !numbers.includes(n))
    const sizes = (seasons: number[]) =>
      Object.fromEntries(seasons.map((n) => [String(n), e.seasonBytes![n]]))
    const bytes = removing.reduce((total, n) => total + e.seasonBytes![n], 0)
    const estimate = Math.round(e.estimate * (bytes / e.actual!))
    // Release and reclaim the season keys inside this one transaction. No quota
    // is returned until an admin takes over or confirms removal of these files.
    const target = this.commit(a, e, "removal", "Requested removal · " + namesForSeasons(removing), {
      seasons: removing,
      actual: bytes,
      estimate,
      seasonBytes: sizes(removing),
    })
    this.store.putEntry(a.room, {
      ...e,
      id: randomUUID(),
      seasons: keeping,
      actual: e.actual! - bytes,
      estimate: e.estimate - estimate,
      seasonBytes: sizes(keeping),
      updated: target.updated,
    })
    return target
  }
  // For files already measured on this volume, manual verification and automatic
  // reconciliation must use the same evidence, delay and single receipt. An
  // empty unmonitored listing may remain in Radarr or Sonarr indefinitely.
  private async verifyMeasured(a: Actor, original: Entry) {
    this.store.limit("sync:" + a.id, 12)
    await this.refresh(a, true)
    this.store.actor(a, true)
    const current = this.store.entry(a.room, original.id)
    this.checkInventory(a.room)
    demand(
      !this.store.room(a.room).volume?.unmatched,
      "Check unmatched files on the media drive, then sync the library again.",
      503,
      "inventory",
    )
    if (current.status === "removed" && !current.returnedToShared) return current
    demand(
      current.status === original.status && current.ownerId === original.ownerId,
      "This request changed. Refresh to see the current storage balance.",
      409,
      "stale",
    )
    if (current.verifyAfter) return current
    const manager = original.media.kind === "movie" ? "Radarr" : "Sonarr"
    if (current.inventoryHold)
      throw new Problem(
        "Removal is unconfirmed. Check the files, monitoring and queue in " +
          manager +
          ", then sync the library. Storage is still held.",
        409,
        "still_present",
      )
    const action =
      current.status === "removal"
        ? " Choose Move to shared to keep the files and release personal storage."
        : ""
    const place = current.media.diskFormat ? "on the media drive" : "in Plex"
    throw new Problem(
      "Files are still " +
        place +
        "." +
        action +
        " To free disk space, remove the selected files in " +
        manager +
        " or Plex first, then verify again.",
      409,
      "still_present",
    )
  }
  async decide(a: Actor, id: string, decision: Decision, note?: string, seasons?: number[]) {
    const admin = !["cancel", "remove", "restore"].includes(decision)
    const me = this.store.actor(a, admin)
    const original = this.store.entry(a.room, id)
    demand(me.role === "admin" || original.ownerId === me.id, "Request not found.", 404)
    if (decision === "approve") return this.approve(a, original)
    if (decision === "verify" && this.store.config.live) {
      demand(
        ["removal", "attention", "queued", "shared"].includes(original.status),
        "Nothing to verify.",
        409,
      )
      if (original.origin === "plex" || original.inventoryHold || original.measured) {
        demand(this.store.config.inventoryUrl, "Reconnect the Plex inventory reader first.", 409, "inventory")
        if (
          original.actual &&
          !original.sharedPending &&
          (original.status === "removal" || original.status === "shared" || original.inventoryHold)
        )
          return this.verifyMeasured(a, original)
      }
      await this.media.ensureAbsent(original.media, original.seasons, true)
      const { media, plan } = original.media.id.startsWith("plex-")
        ? { media: original.media, plan: undefined }
        : await this.media.selection(
            original.media.id,
            original.reacquire ? previousRemovals(this.store, a, original.media.id) : [],
          )
      const checkedRecovery =
        original.reacquire &&
        plan &&
        selectedRecovery(media, original.seasons) &&
        original.seasons.every((n) => plan.episodes.has(n))
      if (original.reacquire) {
        demand(this.store.config.inventoryUrl, "Reconnect the inventory reader first.", 409, "inventory")
        demand(
          checkedRecovery || (!plan && !media.external),
          "Check for active, incomplete or monitored downloads.",
          409,
          "still_present",
        )
        await this.media.verifySearch(original)
      }
      const info =
        original.media.id.startsWith("plex-") || checkedRecovery
          ? { exists: false, external: undefined }
          : await this.media.inspect(media, original.seasons, original.remoteId, original.provider)
      demand(
        !info.exists && !info.external,
        "The title or an active request still exists. Check the library and request queue, then sync before verifying again.",
        409,
        "still_present",
      )
      demand(
        original.status === "removal" ||
          (original.status === "shared" && !original.sharedPending) ||
          Date.now() - original.updated >= 120000,
        "Delivery may still be in progress. Wait two minutes and sync before verifying.",
        409,
        "in_flight",
      )
    }
    return this.store.transaction(() => {
      const actor = this.store.actor(a, admin)
      const e = this.store.entry(a.room, id)
      demand(actor.role === "admin" || e.ownerId === a.id, "Request not found.", 404)
      demand(
        e.updated === original.updated && e.status === original.status,
        "This request changed. Refresh and try again.",
        409,
        "stale",
      )
      const invalid = "That action is no longer available. Refresh and try again."
      if (decision === "share" || decision === "restore")
        demand(
          !e.inventoryHold,
          "Sync the library to confirm which files are still present first.",
          409,
          "inventory",
        )
      switch (decision) {
        case "cancel":
        case "decline":
          demand(e.status === "pending", invalid, 409)
          return this.commit(
            a,
            e,
            decision === "cancel" ? "cancelled" : "declined",
            decision === "cancel" ? "Cancelled" : "Declined",
            { note },
          )
        case "remove":
          demand(e.status === "ready", invalid, 409)
          if (seasons) return this.removeSeasons(a, e, seasons)
          return this.commit(a, e, "removal", "Requested removal")
        case "restore":
          demand(e.status === "removal", invalid, 409)
          return this.commit(a, e, "ready", "Kept in storage")
        case "share": {
          demand(["removal", "ready", "attention", "queued"].includes(e.status), invalid, 409)
          const owner = this.store.people(a.room).find((p) => p.id === e.ownerId)
          const covered = owner ? commitment(owner) - owner.quota : 0
          if (e.origin === "plex") {
            this.checkInventory(a.room)
            const before = unassigned(this.store.state(a).server!)
            const result = this.commit(a, e, "removed", "Returned to Plex library", {
              note: "Returned to the shared Plex library. The files were kept.",
              returnedToShared: true,
              actual: undefined,
              seasonBytes: undefined,
            })
            demand(
              unassigned(this.store.state(a).server!) >= Math.min(0, before),
              "Reduce another limit before returning this selection to the shared library.",
              409,
              "pool",
            )
            return result
          }
          this.checkPool(a, Math.max(0, cost(e) - covered))
          return this.commit(a, e, "shared", "Moved to shared storage", {
            sharedPending: !["ready", "removal"].includes(e.status),
            note: "The server is keeping this title. Your storage has been released.",
          })
        }
        case "verify":
          demand(["removal", "attention", "shared", "queued"].includes(e.status), invalid, 409)
          return this.commit(a, e, "removed", "Confirmed removal", {
            actual: undefined,
            seasonBytes: undefined,
            note: "Storage released.",
          })
        case "complete":
          demand(
            !this.store.config.live && e.status === "queued",
            "Manual completion is only available in the demo.",
            403,
          )
          return this.commit(a, e, "ready", "Simulated import", {
            completedAt: Date.now(),
            actual: e.estimate,
            seasonBytes: demoSizes(e.seasons, e.estimate),
            progress: 100,
          })
      }
    })
  }

  private async approve(a: Actor, original: Entry, automatic = false) {
    demand(original.status === "pending", "This request has already been reviewed.", 409, "stale")
    const live = this.store.config.live
    demand(!live || this.store.config.writes, "The server is in read-only mode.", 409, "disabled")
    if (live) await this.refresh(a)
    const [{ media, plan }, route] = await Promise.all([
      this.media.selection(original.media.id, previousRemovals(this.store, a, original.media.id)),
      this.media.routing(original.media.kind),
    ])
    checkSeasons(media, original.seasons)
    const reacquire = selectedRecovery(media, original.seasons)
    demand(
      reacquire === !!original.reacquire,
      "This title’s availability changed. Check the library before approving.",
      409,
      "stale",
    )
    const [info, plexFree] = await Promise.all([
      reacquire
        ? { exists: false, external: undefined, profileId: plan?.profileId }
        : this.media.inspect(media, original.seasons),
      this.media.ensureAbsent(media, original.seasons),
    ])
    demand(
      !info.exists && !info.external,
      "This title already exists upstream. Decline this request to release its reservation.",
      409,
      "duplicate",
    )
    const send = live ? await this.media.prepare({ ...original, media }, route, plan) : undefined
    const dispatch = this.store.transaction(() => {
      this.store.actor(a, !automatic)
      const e = this.store.entry(a.room, original.id)
      demand(e.status === "pending", "This request has already been reviewed.", 409, "stale")
      const person = this.store.people(a.room).find((p) => p.id === e.ownerId)
      demand(person?.access === "active", "The requester’s access is paused.", 409)
      if (automatic)
        demand(
          person.id === a.id &&
            person.autoApprove === true &&
            !e.reacquire &&
            (!live || this.store.config.writes),
          "Automatic approval is no longer enabled.",
          409,
          "stale",
        )
      const profile =
        person.role === "admin"
          ? route.profiles.find((p) => p.id === e.profileId)
          : profileOf(route.profiles, person, e.media.kind)
      demand(
        profile && profile.id === e.profileId && profile.name === e.profileName,
        "The quality profile changed. Decline and request again.",
        409,
        "profile",
      )
      demand(
        !info.profileId || info.profileId === e.profileId,
        "Another season uses a different profile. Check Sonarr before approval.",
        409,
        "profile",
      )
      const size = estimate(media, profile, e.seasons)
      demand(
        !live || size === e.estimate,
        "The estimate has changed. Decline and request again.",
        409,
        "estimate",
      )
      canFit(remaining(person), 0)
      this.checkPhysical(a, route, 0, plexFree)
      if (reacquire) this.checkInventory(a.room)
      return this.commit(
        a,
        e,
        live ? "sending" : "queued",
        automatic ? "Automatically approved" : "Approved",
        {
          media,
          note: undefined,
          approvedAt: Date.now(),
          autoApproved: automatic || undefined,
          provider: reacquire ? "arr" : this.store.config.provider,
        },
      )
    })
    if (!send) return dispatch
    // Claim locally before making a single external POST. Uncertain outcomes retain the reservation.
    try {
      const remoteId = await send()
      return this.store.transaction(() => {
        const current = this.store.entry(a.room, dispatch.id)
        if (current.status === "shared" && current.sharedPending) {
          this.store.putEntry(a.room, { ...current, remoteId })
          return current
        }
        if (current.status !== "sending") return current
        return this.commit(a, current, "queued", "Sent to library", { remoteId })
      })
    } catch {
      return this.store.transaction(() => {
        const current = this.store.entry(a.room, dispatch.id)
        if (current.status !== "sending") return current
        return this.commit(a, current, "attention", "Delivery needs review", {
          note: "Delivery couldn’t be confirmed. Check the media services and sync before retrying.",
        })
      })
    }
  }
  private refreshing?: Promise<void>
  private checkingQueue?: Promise<void>
  private lastQueueCheck = 0

  private async queues(entries: Entry[], withIdentity: boolean) {
    const queues: Partial<Record<Kind, QueueItem[]>> = {}
    const kinds = new Set(entries.filter(tracking).map((e) => e.media.kind))
    await Promise.all(
      [...kinds].map(async (kind) => {
        try {
          queues[kind] = await this.media.queue(kind, withIdentity)
        } catch {
          // A queue error tells us nothing about whether an import finished.
          // Never change the reservation because progress is unavailable.
        }
      }),
    )
    return queues
  }

  // Active clients share a light queue read. Full reconciliations remain
  // responsible for verifying imports, availability, and storage accounting.
  async refreshTransfers(a: Actor) {
    if (!this.store.config.live || a.room !== "live" || this.refreshing) return
    if (this.checkingQueue) return this.checkingQueue
    if (Date.now() - this.lastQueueCheck < 12_000) return
    const viewer = this.store.actor(a)
    const active = this.store.entries(a.room).filter(tracking)
    if (!active.some((e) => viewer.role === "admin" || e.ownerId === a.id)) return
    const started = Date.now()
    const run = this.queues(active, true).then((queues) => {
      if (this.refreshing || this.lastQueueCheck >= started) return
      this.store.transaction(() => {
        for (const entry of this.store.entries(a.room)) {
          if (!tracking(entry) || !active.some((e) => e.id === entry.id && e.updated === entry.updated))
            continue
          const transfer = transferFor(entry, queues[entry.media.kind], started)
          this.store.setTransfer(a.room, entry.id, transfer)
        }
      })
      this.lastQueueCheck = Date.now()
    })
    this.checkingQueue = run
    try {
      await run
    } finally {
      this.checkingQueue = undefined
    }
  }
  async refresh(a: Actor, force = false) {
    this.store.actor(a, force, true)
    if (a.room !== "live") {
      if (force) this.store.putRoom({ ...this.store.room(a.room), lastSync: Date.now() })
      return
    }
    if (this.refreshing) return this.refreshing
    const room = this.store.room(a.room)
    if (
      !force &&
      Date.now() - (room.lastSync || 0) < (this.store.config.inventoryUrl ? 40_000 : 60_000) &&
      room.profiles.length
    )
      return
    const run = this.syncRoom(room.id)
    this.refreshing = run
    try {
      await run
    } finally {
      this.refreshing = undefined
    }
  }
  private catalogCursor = ""
  private async restoreCatalog() {
    const ids = this.store.missingCatalog(this.catalogCursor)
    if (!ids.length) return
    const budget = AbortSignal.timeout(2500)
    const restore = async () => {
      while (ids.length && !budget.aborted) {
        const id = ids.shift()!
        this.catalogCursor = id
        const result = await this.media.catalogDetail(id, budget).catch(() => undefined)
        if (result) this.store.restoreCatalog(result.media)
      }
    }
    await Promise.all([restore(), restore()])
  }
  async syncRoom(room: string) {
    const config = this.store.config
    if (!config.live || room !== "live") return
    let warning: string | undefined
    try {
      const [movies, shows] = await Promise.all([this.media.routing("movie"), this.media.routing("tv")])
      const profiles = [...movies.profiles, ...shows.profiles]
      const index = await this.media.inventory(
        profiles,
        this.store.inventory(room),
        this.store.entries(room),
        priorSeasons(this.store, room),
      )
      let reconciled = new Set<string>()
      this.store.transaction(() => {
        const existing = this.store.room(room)
        if (index) {
          demand(
            index.items.length || !existing.library?.files,
            "The Plex library unexpectedly returned no files. Check the media mount.",
            503,
            "inventory",
          )
          demand(
            !index.volume.missing,
            "Plex reported missing files. Check the media drive and sync again.",
            503,
            "inventory",
          )
          reconciled = recordScan(this.store, room, index)
          this.store.replaceIndex(room, index)
          if (!existing.library)
            this.store.event(
              { id: "system", room },
              "Imported Plex library",
              index.summary.movies +
                " movies · " +
                index.summary.shows +
                " shows · " +
                describeSize(index.summary.bytes),
            )
        }
        this.store.putRoom({
          ...existing,
          profiles,
          volumes: { movie: movies.free, tv: shows.free },
          library: index?.summary ?? existing.library,
          volume: index?.volume ?? existing.volume,
          inventoryError: !!index?.volume.missing,
        })
        for (const p of this.store.people(room)) {
          if (p.owner && (!p.movieProfile || !p.tvProfile)) {
            p.movieProfile = profiles.find((x) => x.kind === "movie" && x.preferred)!.id
            p.tvProfile = profiles.find((x) => x.kind === "tv" && x.preferred)!.id
            this.store.putMember(room, p)
          }
        }
      })
      await this.restoreCatalog()
      const list = this.store
        .entries(room)
        .filter(
          (e) =>
            ["queued", "attention", "ready", "removal", "shared"].includes(e.status) ||
            (e.status === "sending" && e.updated < Date.now() - 120000),
        )
      const queues = index
        ? { movie: index.managers.movie.queue, tv: index.managers.tv.queue }
        : await this.queues(list, false)
      const checkedAt = Date.now()
      this.lastQueueCheck = checkedAt
      const processNext = async () => {
        while (list.length) {
          const e = list.shift()!
          try {
            if (e.origin === "plex" || reconciled.has(e.id)) continue
            const media = await this.media.detail(e.media.id)
            const info = await this.media.inspect(media, e.seasons, e.remoteId, e.provider)
            this.store.transaction(() => {
              const curr = this.store.entry(room, e.id)
              if (curr.updated !== e.updated || curr.status !== e.status) return
              const next = { ...e, media, progress: info.progress }
              if (info.bytes && info.bytes > 0) {
                next.actual = info.bytes
                next.seasonBytes = info.seasonBytes
              }
              if (e.status === "shared") {
                if (info.complete) next.sharedPending = false
                else if (info.declined && !e.actual && !info.external) next.status = "declined"
              } else if (e.status !== "removal") {
                if (info.exists && info.profileId !== e.profileId) {
                  next.status = "attention"
                  next.note = "The server profile differs from the approved profile. Check the library."
                } else if (info.complete) {
                  next.status = "ready"
                  next.completedAt = e.completedAt ?? (e.status === "ready" ? e.updated : Date.now())
                  next.note = undefined
                  next.progress = 100
                  const item = index?.items.find((t) => t.media.id === e.media.id)
                  if (
                    item &&
                    !item.linked &&
                    e.seasons.every((n) => item.seasons.some((s) => s.number === n)) &&
                    selectedBytes(item, e.seasons) > 0
                  ) {
                    next.measured = true
                    next.actual = selectedBytes(item, e.seasons)
                    if (e.seasons.length)
                      next.seasonBytes = Object.fromEntries(
                        item.seasons
                          .filter((s) => e.seasons.includes(s.number))
                          .map((s) => [s.number, s.bytes]),
                      )
                  }
                } else if (
                  e.reacquire &&
                  !info.bytes &&
                  (e.status === "attention" || Date.now() - e.updated >= 15 * 60_000)
                ) {
                  next.status = "attention"
                  next.note =
                    "No file has arrived from this search. Check the download queue before confirming its absence."
                } else if (info.exists) {
                  next.status = "queued"
                  next.note = undefined
                } else if (info.failed) {
                  next.status = "attention"
                  next.note =
                    "Overseerr reported a failed delivery. Check the original request before releasing storage."
                } else if (info.declined && !e.actual && !info.external) {
                  next.status = "declined"
                  next.note = "Overseerr declined this request."
                } else if (
                  e.status === "ready" ||
                  e.status === "sending" ||
                  (!info.external && Date.now() - e.updated > 86400000)
                ) {
                  next.status = "attention"
                  next.note = "No matching file was found. Check the library before releasing storage."
                }
              }
              if (tracking(next)) next.transfer = transferFor(next, queues[e.media.kind], checkedAt, info)
              else delete next.transfer
              if (next.status !== e.status || next.actual !== e.actual) {
                next.updated = Date.now()
                this.store.event(
                  { room, id: "system" },
                  "Library updated",
                  e.media.title + " · " + next.status,
                  e.ownerId,
                )
              }
              this.store.putEntry(room, next)
            })
          } catch (err) {
            warning = err instanceof Problem ? err.message : "Some media could not be synced."
          }
        }
      }
      await Promise.all(Array.from({ length: 3 }, processNext))
    } catch (err) {
      if (config.inventoryUrl)
        this.store.transaction(() => this.store.putRoom({ ...this.store.room(room), inventoryError: true }))
      warning = err instanceof Problem ? err.message : "Could not sync the media services."
    }
    this.store.transaction(() =>
      this.store.putRoom({ ...this.store.room(room), lastSync: Date.now(), error: warning }),
    )
  }
}
