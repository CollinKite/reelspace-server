import assert from "node:assert/strict"
import test from "node:test"
import { Harness, check, result, grant, update } from "./fixture"
import { bob } from "./upstream"
import { GB, unassigned } from "../src/lib/model"
import { Problem } from "../src/server/errors"

test("only members request an increase, only admins can grant it and approval is idempotent", async (t) => {
  const f = new Harness(t)
  const { member, admin } = await f.users()
  const ask = { decision: "ask", quota: 40, message: "Room for one more season" }
  await assert.rejects(f.call("space", ask, admin), check(403))
  await assert.rejects(f.call("space", { ...ask, quota: 30 }, member), check("quota"))
  const state = result(await f.call("space", ask, member)).state
  assert.equal(state.me.space?.status, "pending")
  assert.equal(state.me.quota, 30 * GB)
  await assert.rejects(f.call("space", ask, member), check("duplicate"))
  const reviewed = await f.state(admin)
  assert.equal(reviewed.server?.allocated, 90 * GB)
  assert.equal(reviewed.users?.find((u) => u.space)?.space?.message, ask.message)
  const approve = { decision: "grant", id: state.me.space!.id }
  await assert.rejects(f.call("space", approve, member), check(403))
  const race = await Promise.allSettled([f.call("space", approve, admin), f.call("space", approve, admin)])
  assert.equal(race.filter((p) => p.status === "fulfilled").length, 1)
  assert.equal((await f.state(admin)).server?.allocated, 100 * GB)
  const me = (await f.state(member)).me
  assert.equal(me.quota, 40 * GB)
  assert.equal(me.space?.status, "granted")
  await f.call("space", { id: approve.id, decision: "dismiss" }, member)
  assert.equal((await f.state(member)).me.space, undefined)
})

test("two pending increases can compete for the last 10 GB but never overcommit", async (t) => {
  const f = new Harness(t, { pool: 130 * GB })
  const { member, admin } = await f.users()
  await f.call("add", { plexId: String(bob.id), ...grant }, admin)
  const second = await f.login(bob)
  const requests = await Promise.all(
    [member, second].map(async (user) => {
      const pending = await f.call("space", { decision: "ask", quota: 40 }, user)
      return result(pending).state.me.space!
    }),
  )
  await assert.rejects(f.call("space", { decision: "withdraw", id: requests[0].id }, second), check(404))
  const race = await Promise.allSettled(
    requests.map(({ id }) => f.call("space", { id, decision: "grant" }, admin)),
  )
  const failure = race.find((p) => p.status === "rejected")!
  assert(failure.reason instanceof Problem)
  assert.equal(failure.reason.code, "pool")
  const s = await f.state(admin)
  assert.equal(s.server!.allocated, s.server!.capacity)
  assert.equal(s.users!.filter((u) => u.space?.status === "granted").length, 1)
  const other = s.users!.find((p) => p.space?.status === "pending")!
  await f.call("space", { id: other.space!.id, decision: "decline", reply: "Try next week." }, admin)
  const rejected = (await f.state(other.plexId === "101" ? member : second)).me
  assert.equal(rejected.quota, 30 * GB)
  assert.equal(rejected.space!.reply, "Try next week.")
})
test("withdrawal and manual admin changes invalidate stale decisions", async (t) => {
  const f = new Harness(t)
  const { member, admin } = await f.users()
  const ask = async () => result(await f.call("space", { decision: "ask", quota: 40 }, member)).state.me
  const before = await ask()
  await f.call("space", { id: before.space!.id, decision: "withdraw" }, member)
  await assert.rejects(f.call("space", { id: before.space!.id, decision: "grant" }, admin), check(404))
  const after = await ask()
  await f.call("member", update(after, { quota: 50 }), admin)
  await assert.rejects(f.call("space", { id: after.space!.id, decision: "grant" }, admin), check("stale"))
  assert.equal((await f.state(member)).me.quota, 50 * GB)
})
test("an orphaned import keeps its physical reservation and request claim until actual files arrive", async (t) => {
  const f = new Harness(t)
  const { member, admin } = await f.users()
  f.upstream.free = 20 * GB
  const request = await f.request(member)
  await f.decide(admin, request.id, "approve")
  await f.call("delete-account", { confirm: "DELETE" }, member)
  const state = await f.sync(admin)
  assert.equal(state.availability["movie-1"], "requested")
  assert.equal(state.server?.shared, 10 * GB)
  assert.equal(state.server?.outstanding, 10 * GB)
  assert.equal(state.server?.volumes?.movie, 20 * GB)
  await assert.rejects(
    f.request(admin, { id: "movie-2", seasons: [], profileId: 4, estimate: 10 * GB }),
    check("disk"),
  )
  f.upstream.movieRows = [{ id: 901, qualityProfileId: 4, tmdbId: 1, sizeOnDisk: 8 * GB, hasFile: true }]
  const ready = await f.sync(admin)
  assert.equal(ready.availability["movie-1"], "available")
  assert.equal(ready.server?.shared, 8 * GB)
  assert.equal(ready.server?.outstanding, 0)
})
test("temporary service gaps cannot release an uncertain delivery immediately", async (t) => {
  const f = new Harness(t)
  const { member, admin } = await f.users()
  f.upstream.failedPost = true
  const e = await f.request(member)
  const hold = await f.decide(admin, e.id, "approve")
  assert.equal(hold.status, "attention")
  await assert.rejects(f.decide(admin, e.id, "verify"), check("in_flight"))
  assert.equal((await f.state(member)).me.reserved, 10 * GB)
})

test("file overages reduce unassigned capacity and raising the limit charges only new bytes", async (t) => {
  const f = new Harness(t, { pool: 80 * GB })
  const { member, admin } = await f.users(10)
  const entry = await f.request(member)
  await f.decide(admin, entry.id, "approve")
  f.upstream.movieRows = [{ id: 901, qualityProfileId: 4, tmdbId: 1, sizeOnDisk: 16 * GB, hasFile: true }]
  const s = (await f.sync(admin)).server!
  assert.deepEqual([s.overage, s.allocated, unassigned(s)], [6 * GB, 70 * GB, 4 * GB])
  await assert.rejects(f.call("add", { ...grant, plexId: "102", quota: 5 }, admin), check("pool"))
  await assert.rejects(f.call("pool", { capacity: 75 }, admin), check("pool"))
  const asked = result(await f.call("space", { decision: "ask", quota: 19 }, member)).state.me.space!
  await f.call("space", { decision: "grant", id: asked.id }, admin)
  const after = (await f.state(admin)).server!
  assert.equal(unassigned(after), GB)
  assert.equal(after.overage, 0)
  await f.call("add", { ...grant, plexId: "102", quota: 1 }, admin)
  assert.equal(unassigned((await f.state(admin)).server!), 0)
})
test("an upgrade cannot bypass the overall budget at reservation or approval, and reductions can repair it", async (t) => {
  const f = new Harness(t, { pool: 70 * GB })
  const { member, admin } = await f.users(10)
  const e = await f.request(member)
  await f.decide(admin, e.id, "approve")
  const pending = await f.request(admin, { id: "movie-2", seasons: [], profileId: 4, estimate: 10 * GB })
  f.upstream.movieRows = [{ id: 901, qualityProfileId: 4, tmdbId: 1, sizeOnDisk: 65 * GB, hasFile: true }]
  const s = await f.sync(admin)
  assert.equal(unassigned(s.server!), -55 * GB)
  await assert.rejects(f.decide(admin, pending.id, "approve"), check("pool"))
  await f.decide(admin, pending.id, "cancel")
  await assert.rejects(
    f.request(admin, { id: "movie-3", seasons: [], profileId: 4, estimate: 10 * GB }),
    check("pool"),
  )
  assert.equal(f.upstream.sends.length, 1)
  await f.call("member", update((await f.state(admin)).me, { quota: 25 }), admin)
  await f.call("member", update((await f.state(admin)).me, { quota: 5 }), admin)
  assert.equal(unassigned((await f.state(admin)).server!), 0)
  await f.call("member", update((await f.state(member)).me, { quota: 65 }), admin)
  assert.equal(unassigned((await f.state(admin)).server!), 0)
})
test("moving an oversized title to shared storage transfers the excess without double billing", async (t) => {
  const f = new Harness(t, { pool: 86 * GB })
  const { member, admin } = await f.users(10)
  const e = await f.request(member)
  await f.decide(admin, e.id, "approve")
  f.upstream.movieRows = [{ id: 901, qualityProfileId: 4, tmdbId: 1, sizeOnDisk: 16 * GB, hasFile: true }]
  assert.equal(unassigned((await f.sync(admin)).server!), 10 * GB)
  await f.decide(admin, e.id, "share")
  const s = (await f.state(admin)).server!
  assert.deepEqual([s.overage, s.shared, unassigned(s)], [0, 16 * GB, 0])
  assert.equal((await f.state(member)).me.used, 0)
})
