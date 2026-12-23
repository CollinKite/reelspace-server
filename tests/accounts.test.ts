import assert from "node:assert/strict"
import test from "node:test"
import { ZodError } from "zod"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { GB } from "../src/lib/model"
import { digest, nonce } from "../src/server/store"
import { Harness, grant, check, result, update } from "./fixture"
import { owner, alice, bob } from "./upstream"

test("a Plex account with missing email verification cannot take an invited allocation", async (t) => {
  const f = new Harness(t)
  const admin = await f.login()
  const { code } = result(await f.call("invite", { ...grant, email: alice.email }, admin))
  const noConfirmation = { ...alice }
  Reflect.deleteProperty(noConfirmation, "confirmed")
  await assert.rejects(f.login(noConfirmation, code), check("unverified"))
  assert.equal((await f.state(admin)).invites?.length, 1)
  const pending = await f.state(await f.login(noConfirmation))
  assert.equal(pending.me.access, "pending")
  const verified = await f.state(await f.login(alice, code))
  assert.equal(verified.me.access, "active")
})

test("admins can pause an unknown account without granting storage or depending on live profiles", async (t) => {
  const f = new Harness(t, { pool: 60 * GB })
  const admin = await f.login()
  const stranger = await f.login(bob)
  const { id, revision } = (await f.state(stranger)).me
  const owner = (await f.state(admin)).me
  f.api.store.putRoom({ ...f.api.store.room("live"), profiles: [] })
  f.upstream.disconnected = true
  await assert.rejects(f.call("pause", { id, revision }, stranger), check("pending"))
  await assert.rejects(f.call("pause", { id: owner.id, revision: owner.revision }, admin), check(409))
  await assert.rejects(f.call("pause", { id, revision: revision + 1 }, admin), check("stale"))
  const state = result(await f.call("pause", { id, revision }, admin)).state
  const paused = state.users?.find((p) => p.id === id)
  assert.equal(paused?.access, "paused")
  assert.equal(paused.quota, 0)
  assert.equal(state.server?.allocated, state.server?.capacity)
  await assert.rejects(f.state(stranger), check(401))
  await assert.rejects(f.login(bob), check("paused"))
})

test("signing out everywhere revokes web and native sessions for one account only", async (t) => {
  const f = new Harness(t)
  const { member, admin } = await f.users()
  const phone = await f.login(alice, undefined, "native")
  const second = await f.login(alice)
  await f.call("save", { id: "movie-1", saved: true }, member)
  const done = await f.call("sign-out-all", {}, phone, "native")
  assert(done.clear)
  for (const token of [member, second]) await assert.rejects(f.state(token), check(401))
  await assert.rejects(f.call("state", {}, phone, "native"), check(401))
  const state = await f.state(admin)
  assert.equal(state.history?.[0].action, "Signed out on all devices")
  assert.equal((await f.state(await f.login(alice))).saved[0].id, "movie-1")
})

test("another browser cannot finish a challenge, replay a session cookie as native, or sign the owner out", async (t) => {
  const f = new Harness(t)
  const other = { ip: "127.0.0.1", channel: "web" as const, device: "another-browser-9999" }
  const { challenge } = await f.start(owner)
  await assert.rejects(f.api.handle("plex-finish", { challenge }, other), check("device"))
  const token = (await f.call("plex-finish", { challenge })).token!
  await assert.rejects(f.api.handle("state", {}, { ...other, token }), check(401))
  await assert.rejects(f.api.handle("state", {}, { ...other, device: undefined, token }), check(401))
  await assert.rejects(f.call("state", {}, token, "native"), check(401))
  await f.api.handle("sign-out", {}, { ...other, token })
  assert((await f.state(token)).me.owner)
  await assert.rejects(
    f.api.handle("plex-start", { device: "test-web-browser-1234" }, other),
    check("device"),
  )
})
test("an owner change on restart revokes the previous owner's credentials and invites without losing charges", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "reelspace-owner-"))
  const db = join(dir, "switch.sqlite")
  const original = new Harness(t, { db })
  const { member, admin } = await original.users()
  const request = await original.request(admin)
  await original.call("invite", { ...grant, email: bob.email }, admin)
  const newOwner = await original.state(member)
  await original.call("member", update(newOwner.me, { access: "paused" }), admin)
  const changed = new Harness(t, { db, owner: String(alice.id) })
  const state = await changed.state(await changed.login(alice))
  assert(state.me.owner)
  assert.equal(state.me.role, "admin")
  assert.equal(state.me.quota, 30 * GB)
  assert.equal(state.invites?.length, 0)
  assert.equal(state.entries[0].id, request.id)
  const previous = state.users?.find((p) => p.plexId === String(owner.id))
  assert(!previous?.owner)
  assert.equal(previous?.access, "paused")
  assert.equal(previous?.reserved, 10 * GB)
  await assert.rejects(changed.state(admin), check(401))
  await assert.rejects(changed.login(owner), check("paused"))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
})

test("Plex login starts with a strong PIN, uses an origin-bound channel, and consumes it once", async (t) => {
  const f = new Harness(t)
  const start = await f.start(owner, undefined, "native")
  assert.match(start.challenge, /^[\w-]{43}$/)
  const url = new URL(start.url)
  assert.equal(url.origin, "https://app.plex.tv")
  const args = new URLSearchParams(url.hash.slice(2))
  assert.equal(args.get("forwardUrl"), "https://test.local/plex-complete")
  assert(!start.url.includes(start.challenge))
  assert.equal(f.api.store.one("SELECT hash FROM pins")?.hash, digest(start.challenge))
  const body = { challenge: start.challenge }
  await assert.rejects(f.call("plex-finish", body), check(403))
  f.upstream.waiting = true
  assert.deepEqual((await f.call("plex-finish", body, undefined, "native")).body, { waiting: true })
  f.upstream.waiting = false
  const login = await f.call("plex-finish", body, undefined, "native")
  assert(login.token)
  const s = result(login).state
  assert(s.me.owner && s.me.role === "admin" && s.me.access === "active")
  assert.equal(s.me.quota, 60 * GB)
  assert.equal(s.me.movieProfile, 4)
  assert.equal(s.me.tvProfile, 4)
  assert.equal(s.profiles.length, 6)
  assert.equal(f.api.store.one("SELECT hash FROM sessions")?.hash, digest("native:" + login.token))
  for (const value of [
    "synthetic-plex",
    "seerr-test",
    "sonarr-test",
    "radarr-test",
    login.token,
    owner.email,
  ])
    assert(!JSON.stringify(s).includes(value))
  await assert.rejects(f.call("plex-finish", body, undefined, "native"), check("expired"))
  await assert.rejects(f.state(login.token), check(401))
  assert.equal(result(await f.call("state", {}, login.token, "native")).state.me.owner, true)
  await f.call("sign-out", {}, login.token, "native")
  await assert.rejects(f.call("state", {}, login.token, "native"), check(401))
})
test("expired, misbound, restricted and unverified Plex accounts cannot start a session", async (t) => {
  const f = new Harness(t)
  await assert.rejects(f.login({ ...alice, restricted: true }), check("restricted"))
  await assert.rejects(f.login({ ...alice, confirmed: false }), check("restricted"))
  f.upstream.wrongPin = true
  await assert.rejects(f.login(), check("offline"))
  f.upstream.wrongPin = false
  f.upstream.pinExpired = true
  await assert.rejects(f.login(), check("expired"))
  const { challenge } = await f.start()
  f.api.store.run("UPDATE pins SET expires=0")
  await assert.rejects(f.call("plex-finish", { challenge }), check("expired"))
  assert.equal(f.api.store.one("SELECT count(*) n FROM sessions")?.n, 0)
})
test("an unknown account gets pending status even if the username matches the owner", async (t) => {
  const f = new Harness(t)
  const forged = await f.login({ ...alice, username: owner.username })
  const state = await f.state(forged)
  assert.deepEqual(
    [state.me.access, state.me.role, state.me.owner, state.me.quota],
    ["pending", "user", false, 0],
  )
  assert.deepEqual(
    [state.users, state.server, state.invites, state.history],
    [undefined, undefined, undefined, undefined],
  )
  assert.deepEqual(state.profiles, [])
  for (const action of [
    "discover",
    "pool",
    "search",
    "details",
    "directory",
    "save",
    "request",
    "sync",
    "member",
    "add",
    "switch",
    "decide",
  ])
    await assert.rejects(f.call(action, {}, forged), check("pending"))
  const admin = await f.login()
  const { users } = await f.state(admin)
  const pending = users!.find((p) => p.id === state.me.id)!
  await f.call("member", update(pending, { access: "active", ...grant }), admin)
  assert.equal((await f.state(forged)).me.quota, 30 * GB)
})
test("live clients cannot select demo roles, supply member IDs for requests or send invalid JSON fields", async (t) => {
  const f = new Harness(t)
  const { admin, member } = await f.users()
  assert.deepEqual((await f.call("session")).body, { signedIn: false })
  await assert.rejects(f.call("demo"), check(403))
  await assert.rejects(f.call("switch", { role: "admin" }, member), check(403))
  await assert.rejects(f.call("state", {}, nonce()), check(401))
  await assert.rejects(f.call("state", { admin: true }, member), ZodError)
  await assert.rejects(f.call("request", { ownerId: "spoofed" }, member), ZodError)
  await assert.rejects(f.call("details", { id: "../settings" }, member), ZodError)
  await assert.rejects(f.call("pool", { capacity: 1.5 }, admin), ZodError)
  await assert.rejects(f.call("pool", { capacity: 0 }, admin), ZodError)
  await assert.rejects(f.call("wipe", {}, admin), check(404))
  const entry = await f.request(admin)
  const view = await f.state(member)
  assert.equal(view.entries.length, 0)
  assert.equal(view.availability["movie-1"], "requested")
  assert(!JSON.stringify(view).includes(owner.username))
  assert(!JSON.stringify(view).includes(entry.ownerId))
  await assert.rejects(f.decide(member, entry.id, "cancel"), check(404))
  for (const [action, body] of Object.entries({
    pool: { capacity: 300 },
    directory: {},
    sync: {},
    add: { ...grant, plexId: "102" },
    invite: { ...grant, email: bob.email },
    member: update(view.me, { role: "admin" }),
    decide: { id: entry.id, decision: "approve" },
  })) {
    await assert.rejects(f.call(action, body, member), check(403))
  }
})
test("a late directory response and bookmark cannot outlive the session that requested them", async (t) => {
  const f = new Harness(t)
  const { admin, member } = await f.users()
  f.upstream.onRead = async (path) => {
    if (path === "user") await f.call("sign-out", {}, admin)
    if (path === "movie/1") await f.call("sign-out-all", {}, member)
  }
  await assert.rejects(f.call("directory", {}, admin), check(401))
  await assert.rejects(f.call("save", { id: "movie-1", saved: true }, member), check(401))
  assert.equal((await f.state(await f.login(alice))).saved.length, 0)
})
test("member directory admits only real Plex IDs, allocated profiles and available pool space", async (t) => {
  const f = new Harness(t)
  const admin = await f.login()
  assert.deepEqual(
    result(await f.call("directory", {}, admin)).directory.map((i) => i.plexId),
    ["101", "102"],
  )
  for (const id of ["100", "999"])
    await assert.rejects(f.call("add", { plexId: id, ...grant }, admin), check(404))
  await assert.rejects(f.call("add", { ...grant, plexId: "101", movieProfile: 55 }, admin), check("profile"))
  await assert.rejects(f.call("add", { ...grant, plexId: "101", quota: 101 }, admin), check("pool"))
  await f.call("add", { ...grant, plexId: "101" }, admin)
  await assert.rejects(f.call("add", { ...grant, plexId: "101" }, admin), check("duplicate"))
  await assert.rejects(f.call("pool", { capacity: 89 }, admin), check("pool"))
  await f.call("pool", { capacity: 90 }, admin)
  assert.equal((await f.state(admin)).server?.capacity, 90 * GB)
  assert.equal((await f.state(admin)).server?.allocated, 90 * GB)
})
test("single-use email invitation holds capacity and requires the matching Plex account", async (t) => {
  const f = new Harness(t)
  const admin = await f.login()
  const command = { email: " ALICE@EXAMPLE.TEST ", ...grant }
  const invite = result(await f.call("invite", command, admin))
  assert.equal(invite.state.server?.allocated, 90 * GB)
  assert.equal(f.api.store.one("SELECT hash FROM invites")?.hash, digest(invite.code))
  assert(!JSON.stringify(invite.state).includes(invite.code))
  await assert.rejects(f.call("invite", command, admin), check("duplicate"))
  await assert.rejects(f.login(bob, invite.code), check("wrong_account"))
  const member = await f.login(alice, invite.code)
  const view = await f.state(member)
  assert.equal(view.me.access, "active")
  assert.equal(view.me.quota, 30 * GB)
  assert.equal((await f.state(admin)).invites?.length, 0)
  assert.equal((await f.state(admin)).server?.allocated, 90 * GB)
  await assert.rejects(f.login(alice, invite.code), check("expired"))
})
test("already active accounts release a matching invite exactly once and keep their existing role and quota", async (t) => {
  const f = new Harness(t)
  const { member, admin } = await f.users(15)
  const invite = result(await f.call("invite", { email: alice.email, ...grant, movieProfile: 3 }, admin))
  assert.equal(invite.state.server?.allocated, 105 * GB)
  await assert.rejects(f.login(owner, invite.code), check("wrong_account"))
  const first = await f.start(alice, invite.code)
  const second = await f.start(alice, invite.code)
  const finish = await f.call("plex-finish", { challenge: first.challenge })
  assert.deepEqual(result(finish).state.me, (await f.state(member)).me)
  assert.equal(result(finish).state.me.quota, 15 * GB)
  assert.equal(result(finish).state.me.movieProfile, 4)
  await assert.rejects(f.call("plex-finish", { challenge: second.challenge }), check("expired"))
  const state = await f.state(admin)
  assert.equal(state.server?.allocated, 75 * GB)
  assert.equal(state.invites?.length, 0)
})
test("revocation between sign-in and callback prevents invite redemption, expiry releases space", async (t) => {
  const f = new Harness(t)
  const admin = await f.login()
  const create = async () => result(await f.call("invite", { ...grant, email: bob.email }, admin))
  const first = await create()
  const { challenge } = await f.start(bob, first.code)
  await f.call("revoke", { id: first.state.invites![0].id }, admin)
  await assert.rejects(f.call("plex-finish", { challenge }), check("expired"))
  assert.equal((await f.state(admin)).server?.allocated, 60 * GB)
  const second = await create()
  f.api.store.run("UPDATE invites SET expires=0")
  await assert.rejects(f.start(bob, second.code), check("expired"))
  assert.equal((await f.state(admin)).server?.allocated, 60 * GB)
})
test("pausing revokes all sessions, outdated forms cannot restore access, owner cannot be demoted", async (t) => {
  const f = new Harness(t)
  const { admin, member } = await f.users()
  const second = await f.login(alice)
  const before = (await f.state(member)).me
  await f.call("member", update(before, { access: "paused" }), admin)
  await assert.rejects(f.call("member", update(before, { quota: 12 }), admin), check("stale"))
  for (const session of [member, second]) await assert.rejects(f.state(session), check(401))
  await assert.rejects(f.login(alice), check("paused"))
  const s = await f.state(admin)
  const paused = s.users!.find((p) => p.access === "paused")!
  await f.call("member", update(paused, { access: "active", role: "admin" }), admin)
  const other = await f.login(alice)
  await assert.rejects(f.call("member", update(s.me, { role: "user" }), other), check(409))
  await assert.rejects(f.call("member", update(s.me, { access: "paused" }), admin), check(409))
  const promoted = (await f.state(other)).me
  await f.call("invite", { ...grant, email: bob.email }, other)
  await f.call("member", update(promoted, { role: "user" }), admin)
  await assert.rejects(f.state(other), check(401))
  assert.equal((await f.state(admin)).invites?.length, 0)
})
test("demo rooms, watchlists, tokens and expired sessions are isolated", async (t) => {
  const f = new Harness(t, { live: false, writes: false })
  const a = await f.call("demo"),
    b = await f.call("demo")
  const own = result(a).state.entries.find((e) => e.status === "pending")!
  await assert.rejects(f.decide(b.token!, own.id, "approve"), check(404))
  await f.call("save", { id: "orbit", saved: true }, a.token)
  assert(!(await f.state(b.token!)).saved.some((m) => m.id === "orbit"))
  await assert.rejects(f.start(), check(403))
  f.api.store.run("UPDATE sessions SET expires=0")
  f.api.store.cleanup()
  await assert.rejects(f.state(a.token!), check(401))
})
test("rate limits persist in SQLite and expire", async (t) => {
  const f = new Harness(t)
  f.api.store.limit("fixture-device", 1)
  assert.throws(() => f.api.store.limit("fixture-device", 1), check(429))
  f.api.store.run("UPDATE limits SET expires=0")
  f.api.store.limit("fixture-device", 1)
})
