import test from "node:test"
import assert from "node:assert/strict"
import { GB } from "../src/lib/model"
import { Harness, check, film, grant, result, show, update } from "./fixture"
import { alice, standalone } from "./upstream"

async function enable(h: Harness, admin: string, member: string) {
  const change = update((await h.state(member)).me, { autoApprove: true })
  await h.call("member", change, admin)
  return change
}

test("only admins can opt a member in, older clients preserve the choice and pending requests stay pending", async (t) => {
  const h = new Harness(t)
  const { admin, member } = await h.users()
  const existing = await h.request(member)
  const edit = update((await h.state(member)).me, { autoApprove: true })
  await assert.rejects(h.call("member", edit, member), check(403))
  await assert.rejects(h.call("request", { ...show, autoApprove: true }, member))
  await h.call("member", edit, admin)
  await assert.rejects(h.call("member", edit, admin), check("stale"))
  await h.call("member", update((await h.state(member)).me), admin)
  assert.equal((await h.state(member)).me.autoApprove, true)
  assert.equal(h.upstream.sends.length, 0)
  const race = await Promise.allSettled([h.call("request", show, member), h.call("request", show, member)])
  assert.equal(race.filter((r) => r.status === "fulfilled").length, 1)
  const state = await h.state(member)
  const sent = state.entries.find((e) => e.media.id === show.id)!
  assert.equal(sent.status, "queued")
  assert.equal(sent.autoApproved, true)
  assert.ok(sent.approvedAt && sent.approvedAt >= sent.created)
  assert.equal(state.entries.find((e) => e.id === existing.id)?.status, "pending")
  assert.equal(state.me.reserved, film.estimate + show.estimate)
  assert.equal(h.upstream.sends.length, 1)
  assert.deepEqual(h.upstream.sends[0].body.seasons, [1])
  await assert.rejects(h.decide(member, existing.id, "approve"), check(403))
  await assert.rejects(h.decide(admin, sent.id, "approve"), check("stale"))
  const audit = (await h.state(admin)).history!
  assert.equal(audit.filter((e) => e.action === "Automatically approved").length, 1)
  assert.ok(audit.some((e) => e.action === "Enabled auto-approval"))
})

test("auto-approval respects grants, quota, service read-only mode and pause", async (t) => {
  const h = new Harness(t, { writes: false })
  const admin = await h.login()
  const invite = result(
    await h.call("invite", { ...grant, email: alice.email, quota: 10, autoApprove: true }, admin),
  ).code
  const member = await h.login(alice, invite)
  assert.equal((await h.state(member)).me.autoApprove, false)
  assert.ok((await h.state(admin)).users?.find((p) => !p.owner)?.autoApprove)
  await assert.rejects(h.request(member, { ...film, profileId: 3 }), check("profile"))
  await h.request(member)
  await assert.rejects(h.request(member, show), check("quota"))
  const person = (await h.state(member)).me
  await h.call("pause", { id: person.id, revision: person.revision }, admin)
  const paused = (await h.state(admin)).users!.find((p) => p.id === person.id)!
  assert.equal(paused.autoApprove, false)
  assert.equal(h.upstream.sends.length, 0)
})

test("revoking the preference during a slow check retains one reviewable reservation and makes no delivery", async (t) => {
  const h = new Harness(t)
  const { admin, member } = await h.users()
  await enable(h, admin, member)
  const change = update((await h.state(member)).me, { autoApprove: false })
  let reads = 0
  h.upstream.onRead = async (path) => {
    if (path === "movie/1" && ++reads === 2) await h.call("member", change, admin)
  }
  const entry = result(await h.call("request", film, member)).state.entries[0]
  assert.equal(entry.status, "pending")
  assert.match(entry.note!, /admin can review/)
  assert.equal(h.upstream.sends.length, 0)
  assert.equal((await h.state(member)).me.reserved, film.estimate)
  const approved = await h.decide(admin, entry.id, "approve")
  assert.equal(approved.status, "queued")
  assert.equal(approved.note, undefined)
  assert.equal(approved.autoApproved, undefined)
})

test("a lost auto-approval response keeps the claim and never repeats the write", async (t) => {
  const h = new Harness(t)
  const { admin, member } = await h.users()
  await enable(h, admin, member)
  h.upstream.failedPost = true
  const entry = result(await h.call("request", film, member)).state.entries[0]
  assert.equal(entry.status, "attention")
  await assert.rejects(h.call("request", film, member), check("duplicate"))
  await h.sync(admin)
  assert.equal((await h.state(member)).me.reserved, film.estimate)
  assert.equal(h.upstream.sends.length, 1)
})

test("concurrent foreground clients share one queue read and never treat disappearance as an import", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() })
  const h = new Harness(t)
  const { admin, member } = await h.users()
  const packet = result(await h.call("request", film, member))
  assert.equal(packet.requestId, packet.state.entries[0].id)
  const approved = await h.decide(admin, packet.requestId!, "approve")
  h.upstream.movieRows = [{ id: 55, tmdbId: 1, qualityProfileId: 4, hasFile: false }]
  const before = (await h.sync(admin)).entries[0]
  assert.equal(before.id, approved.id)
  const reads: string[] = []
  h.upstream.onRead = async (path) => {
    reads.push(path)
  }
  h.upstream.movieQueue = [
    { movieId: 55, movie: { tmdbId: 1 }, status: "downloading", size: 120, sizeleft: 80 },
    { movieId: 77, movie: { tmdbId: 99 }, status: "downloading", size: 700, sizeleft: 700 },
  ]
  t.mock.timers.tick(13_000)
  const viewers = await Promise.all([h.state(admin), h.state(member)])
  for (const viewer of viewers) {
    const entry = viewer.entries[0]
    assert.equal(entry.transfer?.stage, "downloading")
    assert.equal(entry.transfer?.received, 40)
    assert.equal(entry.updated, before.updated)
  }
  h.upstream.movieQueue = []
  assert.equal((await h.state(member)).entries[0].transfer?.stage, "downloading")
  assert.deepEqual(reads, ["queue"])
  t.mock.timers.tick(13_000)
  const checking = await h.state(member)
  assert.deepEqual(reads, ["queue", "queue"])
  assert.equal(checking.entries[0].transfer?.stage, "checking")
  assert.equal(checking.entries[0].status, "queued")
  assert.equal(checking.me.reserved, film.estimate)
  h.upstream.onRead = async () => {
    throw new Error("queue unavailable")
  }
  t.mock.timers.tick(13_000)
  const offline = await h.state(member)
  assert.equal(offline.entries[0].transfer?.stage, "unavailable")
  assert.equal(offline.me.reserved, film.estimate)
  assert.equal(h.upstream.sends.length, 1)
})

test("movie download bytes, import and measured completion are separate and reveal no queue metadata", async (t) => {
  const h = new Harness(t)
  const { admin, member } = await h.users()
  const request = await h.request(member)
  await h.decide(admin, request.id, "approve")
  h.upstream.movieRows = [{ id: 55, tmdbId: 1, qualityProfileId: 4, hasFile: false }]
  const eta = Date.now() + 500_000
  const task = {
    movieId: 55,
    downloadId: "private-queue-id",
    size: 8 * GB,
    sizeleft: 2 * GB,
    status: "downloading",
    title: "private-release",
    downloadClient: "private-client",
    outputPath: "/private/path",
    estimatedCompletionTime: new Date(eta).toISOString(),
  }
  h.upstream.movieQueue = [task, { ...task, movieId: 67, downloadId: "other", sizeleft: 0 }]
  let entry = (await h.sync(admin)).entries[0]
  assert.equal(entry.status, "queued")
  assert.equal(entry.transfer?.stage, "downloading")
  assert.equal(entry.transfer?.received, 6 * GB)
  assert.equal(entry.transfer?.total, 8 * GB)
  assert.equal(entry.transfer?.eta, eta)
  assert.equal(entry.transfer?.jobs, 1)
  const state = await h.state(member)
  assert.doesNotMatch(JSON.stringify(state), /private-|private\/path|downloadId|outputPath/)
  assert.equal(state.me.reserved, film.estimate)
  h.upstream.movieQueue = [
    { ...task, sizeleft: 0, status: "completed", trackedDownloadState: "importPending" },
  ]
  entry = (await h.sync(admin)).entries[0]
  assert.equal(entry.transfer?.stage, "importing")
  assert.equal(entry.status, "queued")
  assert.equal(entry.actual, undefined)
  h.upstream.movieQueue = []
  entry = (await h.sync(admin)).entries[0]
  assert.equal(entry.status, "queued")
  assert.equal(entry.transfer?.stage, "waiting")
  h.upstream.movieRows[0] = { ...h.upstream.movieRows[0], hasFile: true, movieFile: { size: 8 * GB } }
  entry = (await h.sync(admin)).entries[0]
  assert.equal(entry.status, "ready")
  assert.ok(entry.completedAt)
  assert.equal(entry.transfer, undefined)
  assert.equal((await h.state(member)).me.used, 8 * GB)
})

test("Sonarr season packs count once, separately from the number of imported episodes and other members' seasons", async (t) => {
  const h = new Harness(t)
  const { admin, member } = await h.users()
  const one = await h.request(member, show)
  const two = await h.request(admin, { ...show, seasons: [2], estimate: 5.3 * GB })
  await h.decide(admin, one.id, "approve")
  await h.decide(admin, two.id, "approve")
  h.upstream.tvRows = [
    {
      id: 65,
      tvdbId: 201,
      qualityProfileId: 4,
      monitored: true,
      seasons: [1, 2].map((seasonNumber) => ({
        monitored: true,
        seasonNumber,
        statistics: {
          sizeOnDisk: 2 * GB,
          episodeFileCount: 1,
          totalEpisodeCount: seasonNumber === 1 ? 4 : 3,
        },
      })),
    },
  ]
  const row = {
    seriesId: 65,
    seasonNumber: 1,
    downloadId: "pack",
    sizeleft: 2 * GB,
    size: 4 * GB,
    status: "downloading",
  }
  h.upstream.tvQueue = [
    row,
    { ...row, episodeId: 2 },
    { ...row, downloadId: "single", size: GB, sizeleft: GB },
    { ...row, downloadId: "unknown", seasonNumber: null },
    { ...row, seriesId: 88, downloadId: "unrelated" },
    { ...row, seasonNumber: 2, downloadId: "second", status: "paused" },
  ]
  const full = await h.sync(admin)
  const first = full.entries.find((e) => e.id === one.id)!
  assert.deepEqual(
    [first.transfer?.jobs, first.transfer?.received, first.transfer?.total],
    [2, 2 * GB, 5 * GB],
  )
  assert.deepEqual(
    [first.transfer?.importedEpisodes, first.transfer?.expectedEpisodes, first.progress],
    [1, 4, 25],
  )
  assert.equal(full.entries.find((e) => e.id === two.id)?.transfer?.stage, "paused")
  assert.deepEqual(
    (await h.state(member)).entries.map((e) => e.id),
    [one.id],
  )
  h.upstream.tvQueue = []
  assert.equal((await h.sync(admin)).entries.find((e) => e.id === one.id)?.transfer?.stage, "partial")
})

test("a queue error, unknown size, failure or import block never completes a request", async (t) => {
  const h = new Harness(t, standalone)
  const admin = await h.login()
  const invite = result(await h.call("invite", { ...grant, email: alice.email, autoApprove: true }, admin))
  const member = await h.login(alice, invite.code)
  const created = result(await h.call("request", film, member)).state.entries[0]
  assert.equal(created.autoApproved, true)
  assert.equal(h.upstream.sends[0].host, "radarr.invalid")
  h.upstream.movieRows = [{ id: 55, tmdbId: 1, qualityProfileId: 4, hasFile: false }]
  for (const [stage, fields] of Object.entries({
    paused: { status: "paused" },
    blocked: { status: "completed", trackedDownloadState: "importBlocked" },
    failed: { trackedDownloadState: "failedPending" },
    downloading: { status: "downloading" },
    unavailable: { sizeLeft: -1 },
  })) {
    h.upstream.movieQueue = [{ movieId: 55, sizeLeft: 100, ...fields }]
    const entry = (await h.sync(admin)).entries[0]
    assert.equal(entry.transfer?.stage, stage)
    assert.equal(entry.transfer?.total, undefined)
    assert.equal(entry.status, "queued")
  }
  assert.equal(h.upstream.sends.length, 1)
})
