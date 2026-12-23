import assert from "node:assert/strict"
import test from "node:test"
import { GB, estimate, freeSeasons, remaining, type Entry } from "../src/lib/model"
import { Harness, check, film, show, update, result } from "./fixture"
import { alice, movie, series } from "./upstream"
import { Problem } from "../src/server/errors"

test("an explicit failure keeps its reservation, surfaces the cause and can recover on a later sync", async (t) => {
  const f = new Harness(t)
  const { admin, member } = await f.users()
  const request = await f.request(member)
  assert.equal((await f.decide(admin, request.id, "approve")).status, "queued")
  f.upstream.requestStatus = 4
  const failed = await f.sync(admin)
  assert.equal(failed.entries[0].status, "attention")
  assert.match(failed.entries[0].note || "", /failed delivery/)
  assert.equal((await f.state(member)).me.reserved, film.estimate)
  await assert.rejects(f.decide(admin, request.id, "verify"), check("still_present"))
  await assert.rejects(f.decide(admin, request.id, "approve"), check("stale"))
  f.upstream.movieRows = [movieRow()]
  const ready = await f.sync(admin)
  assert.equal(ready.entries[0].status, "ready")
  assert(!ready.entries[0].note)
  assert.equal(f.upstream.sends.length, 1)
})

function movieRow(bytes = 8 * GB) {
  return { id: 55, tmdbId: 1, hasFile: bytes > 0, qualityProfileId: 4, movieFile: { size: bytes } }
}
function tvRow(files = 2, size = 4 * GB) {
  return {
    id: 65,
    tvdbId: 201,
    qualityProfileId: 4,
    monitored: true,
    seasons: [
      {
        seasonNumber: 1,
        monitored: true,
        statistics: { sizeOnDisk: size, episodeFileCount: files, totalEpisodeCount: 4 },
      },
      {
        seasonNumber: 2,
        monitored: false,
        statistics: { sizeOnDisk: 0, episodeFileCount: 0, totalEpisodeCount: 3 },
      },
    ],
  }
}
function assertWonOnce(rows: PromiseSettledResult<unknown>[], code: string) {
  assert.equal(rows.filter((r) => r.status === "fulfilled").length, 1)
  const failure = rows.find((r) => r.status === "rejected")!
  assert(failure.reason instanceof Problem)
  assert.equal(failure.reason.code, code)
}

test("same-title and same-balance races charge once, even for a member at exact capacity", async (t) => {
  const f = new Harness(t)
  const { admin, member } = await f.users(10)
  assertWonOnce(await Promise.allSettled([f.request(member), f.request(member)]), "duplicate")
  const state = await f.state(member)
  assert.equal(remaining(state.me), 0)
  assert.equal(state.me.reserved, film.estimate)
  await assert.rejects(f.request(admin), check("duplicate"))
  await f.decide(member, state.entries[0].id, "cancel")
  assert.equal((await f.state(member)).me.reserved, 0)
  assertWonOnce(
    await Promise.allSettled([f.request(member), f.request(member, { ...film, id: "movie-2" })]),
    "quota",
  )
  assert.equal(f.upstream.sends.length, 0)
  assert.equal((await f.state(admin)).server?.reserved, film.estimate)
})
test("disjoint seasons can be requested by different users, overlap and mixed profiles are blocked", async (t) => {
  const f = new Harness(t)
  const { admin, member } = await f.users()
  const first = await f.request(member, show)
  const second = { ...show, seasons: [2], estimate: 5_300_000_000 }
  await assert.rejects(f.request(admin, show), check("duplicate"))
  await assert.rejects(f.request(admin, { ...second, profileId: 3, estimate: 3 * GB }), check("profile"))
  const next = await f.request(admin, second)
  const view = await f.state(member)
  assert.deepEqual(view.seasonAvailability["tv-1"], { "1": "requested", "2": "requested" })
  assert.equal(view.entries.length, 1)
  assert.equal(view.entries[0].id, first.id)
  assert.equal(freeSeasons(first.media, view).length, 0)
  assert.equal(view.me.reserved, 7 * GB)
  await f.decide(admin, next.id, "cancel")
  assert.deepEqual(
    freeSeasons(first.media, await f.state(member)).map((s) => s.number),
    [2],
  )
  await assert.rejects(
    f.request(member, { ...second, seasons: [1, 2], estimate: 12_300_000_000 }),
    check("duplicate"),
  )
  await f.decide(admin, first.id, "decline")
  assert.equal((await f.state(member)).seriesProfiles["tv-1"], undefined)
})
test("concurrent season list overlap is atomic even when ordering differs", async (t) => {
  const f = new Harness(t)
  const { member, admin } = await f.users()
  const both = { ...show, seasons: [2, 1], estimate: 12_300_000_000 }
  assertWonOnce(await Promise.allSettled([f.request(member, both), f.request(admin, show)]), "duplicate")
  const state = await f.state(admin)
  assert.equal(state.entries.length, 1)
  const seasons = state.entries[0].seasons
  assert.deepEqual(seasons, seasons.toSorted())
  assert.equal(f.api.store.one("SELECT COUNT(*) AS n FROM claims")?.n, seasons.length)
})
test("only released, existing, distinct seasons with a TVDB match are accepted", async (t) => {
  const f = new Harness(t)
  const { member } = await f.users()
  for (const seasons of [[], [1, 1], [3], [99]]) {
    await assert.rejects(f.request(member, { ...show, seasons }), check(seasons[0] >= 3 ? "season" : 400))
  }
  await assert.rejects(f.request(member, { ...film, seasons: [1] }), check(400))
  f.upstream.titles.set("tv/1", { ...series(1), externalIds: {} })
  await assert.rejects(f.request(member, show), check("unmatched"))
  assert.equal((await f.state(member)).me.reserved, 0)
})
test("a monitored season with zero files is marked requested until actual files appear", async (t) => {
  const f = new Harness(t)
  const member = await f.login()
  f.upstream.tvRows = [tvRow(0, 0)]
  const details = async () => result(await f.call("details", { id: "tv-1" }, member)).media
  const waiting = await details()
  assert.equal(waiting.external, "requested")
  assert.equal(waiting.seasons?.[0].external, "requested")
  assert.deepEqual(
    freeSeasons(waiting, await f.state(member)).map((s) => s.number),
    [2],
  )
  f.upstream.tvRows = [tvRow(1, GB)]
  assert.equal((await details()).external, "partial")
})
test("split season removal preserves exact billing and both claims through confirmation", async (t) => {
  const f = new Harness(t)
  const { member, admin } = await f.users()
  const multi = await f.request(member, { ...show, seasons: [1, 2], estimate: 12.3 * GB })
  await f.decide(admin, multi.id, "approve")
  const first = {
    seasonNumber: 1,
    monitored: true,
    statistics: { episodeFileCount: 4, totalEpisodeCount: 4, sizeOnDisk: 8 * GB + 79 },
  }
  const second = {
    seasonNumber: 2,
    monitored: true,
    statistics: { episodeFileCount: 3, totalEpisodeCount: 3, sizeOnDisk: 5 * GB + 3 },
  }
  const seriesRow = { ...tvRow(), seasons: [first, second] }
  f.upstream.tvRows = [seriesRow]
  assert.equal((await f.sync(admin)).entries[0].status, "ready")
  const scope = { id: multi.id, decision: "remove", seasons: [2] }
  for (const seasons of [[3], [2, 2], [1, 2, 3]])
    await assert.rejects(f.call("decide", { ...scope, seasons }, member), check("season"))
  await assert.rejects(f.call("decide", { ...scope, decision: "verify" }, admin), check(400))
  const view = result(await f.call("decide", scope, member)).state
  assert.equal(view.entries.length, 2)
  assert.equal(view.me.used, 13 * GB + 82)
  const keep = view.entries.find((e) => e.status === "ready")!
  assert.deepEqual(keep.seasons, [1])
  assert.equal(keep.actual, 8 * GB + 79)
  const review = view.entries.find((e) => e.status === "removal")!
  assert.equal(review.id, multi.id)
  assert.deepEqual(review.seasons, [2])
  assert.equal(review.actual, 5 * GB + 3)
  assert.equal(keep.estimate + review.estimate, multi.estimate)
  assert.equal(f.api.store.one("SELECT count(*) AS n FROM claims")?.n, 2)
  await assert.rejects(f.call("decide", scope, member), check(409))
  await assert.rejects(f.decide(admin, review.id, "verify"), check("still_present"))
  f.upstream.tvRows = [{ ...tvRow(), seasons: [first, { seasonNumber: 2, monitored: false }] }]
  await assert.rejects(f.decide(admin, review.id, "verify"), check("still_present"))
  f.upstream.requestRemoved = true
  await f.decide(admin, review.id, "verify")
  await assert.rejects(f.decide(admin, review.id, "verify"), check(409))
  const after = await f.state(member)
  assert.equal(after.me.used, keep.actual)
  assert.equal(after.me.reserved, 0)
  assert.deepEqual(after.seasonAvailability["tv-1"], { "1": "available" })
  assert.equal(f.api.store.one("SELECT count(*) AS n FROM claims")?.n, 1)
  await f.request(member, { ...show, seasons: [2], estimate: 5.3 * GB })
  assert.equal(f.upstream.sends.length, 1)
})
test("a member cannot reclaim a season owned by someone else", async (t) => {
  const f = new Harness(t)
  const { member, admin } = await f.users()
  const item = await f.request(admin, show)
  await f.decide(admin, item.id, "approve")
  f.upstream.tvRows = [tvRow(4)]
  await f.sync(admin)
  await assert.rejects(
    f.call("decide", { id: item.id, decision: "remove", seasons: [1] }, member),
    check(404),
  )
  assert.equal((await f.state(admin)).entries[0].status, "ready")
})
test("Sonarr pre-existing seasons, active monitoring and series-wide profiles are honored", async (t) => {
  const f = new Harness(t)
  const { member, admin } = await f.users()
  f.upstream.tvRows = [tvRow(4)]
  const details = result(await f.call("details", { id: "tv-1" }, member)).media
  assert.equal(details.external, "partial")
  assert.deepEqual(
    freeSeasons(details, await f.state(member)).map((s) => s.number),
    [2],
  )
  assert.equal(details.seriesProfile, 4)
  await assert.rejects(f.request(member, show), check("duplicate"))
  const second = { ...show, seasons: [2], estimate: 5_300_000_000 }
  await assert.rejects(f.request(admin, { ...second, profileId: 3, estimate: 3 * GB }), check("profile"))
  const entry = await f.request(member, second)
  await f.decide(admin, entry.id, "approve")
  assert.deepEqual(f.upstream.sends[0].body.seasons, [2])
  assert.equal(f.upstream.sends[0].body.tvdbId, 201)
})
test("already monitored and already available films are never reserved", async (t) => {
  const f = new Harness(t)
  const admin = await f.login()
  f.upstream.movieRows = [movieRow(0)]
  await assert.rejects(f.request(admin), check("duplicate"))
  f.upstream.movieRows = []
  for (const status of [2, 3, 4, 5]) {
    f.upstream.titles.set("movie/1", { ...movie(1), mediaInfo: { status, ratingKey: "400" } })
    await assert.rejects(f.request(admin), check("duplicate"))
  }
  const media = result(await f.call("details", { id: film.id }, admin)).media
  assert.match(media.plexUrl!, /^https:\/\/app\.plex\.tv\/desktop\/#!\/server\/fakeplex\/details/)
  assert.equal((await f.state(admin)).me.reserved, 0)
})
test("profile equality, price, changed runtime and member allocation are checked on the server", async (t) => {
  const f = new Harness(t)
  const { admin, member } = await f.users()
  await assert.rejects(f.request(member, { ...film, profileId: 3, estimate: 4 * GB }), check("profile"))
  await assert.rejects(f.request(member, { ...film, estimate: 1 }), check("estimate"))
  f.upstream.mismatch = true
  await assert.rejects(f.request(member), check("profile"))
  f.upstream.mismatch = false
  const entry = await f.request(member)
  const person = (await f.state(member)).me
  await assert.rejects(f.call("member", update(person, { movieProfile: 3 }), admin), check("profile"))
  await assert.rejects(f.call("member", update(person, { quota: 9 }), admin), check("quota"))
  f.upstream.titles.set("movie/1", { ...movie(1), runtime: 140 })
  await assert.rejects(f.decide(admin, entry.id, "approve"), check("estimate"))
  f.upstream.titles.clear()
  f.upstream.profileMissing = true
  await assert.rejects(f.decide(admin, entry.id, "approve"), check("profile"))
  f.upstream.profileMissing = false
  f.upstream.movieRows = [movieRow()]
  await assert.rejects(f.decide(admin, entry.id, "approve"), check("duplicate"))
  assert.equal(f.upstream.sends.length, 0)
  await f.decide(admin, entry.id, "decline")
  assert.equal((await f.state(member)).me.reserved, 0)
})
test("physical capacity includes reservations from other users and rechecks the buffer on approval", async (t) => {
  const f = new Harness(t)
  const { admin, member } = await f.users()
  f.upstream.free = 20 * GB
  const first = await f.request(member)
  await assert.rejects(f.request(admin, { ...film, id: "movie-2" }), check("disk"))
  f.upstream.free -= 1
  await assert.rejects(f.decide(admin, first.id, "approve"), check("disk"))
  f.upstream.accessible = false
  await assert.rejects(f.decide(admin, first.id, "approve"), check("storage"))
  f.upstream.accessible = true
  f.upstream.folderMismatch = true
  await assert.rejects(f.request(admin, { ...film, id: "movie-3" }), check("storage"))
  assert.equal(f.upstream.sends.length, 0)
})
test("revocation during the final read prevents a provider write and preserves the pending request", async (t) => {
  for (const provider of ["overseerr", "arr"] as const) {
    const f = new Harness(t, { provider })
    const { member, admin } = await f.users()
    const e = await f.request(member)
    const path = provider === "overseerr" ? "movie" : "movie/lookup"
    f.upstream.onRead = async (route) => {
      if (route === path) await f.call("sign-out-all", {}, admin)
    }
    await assert.rejects(f.decide(admin, e.id, "approve"), check(401))
    assert.equal(f.upstream.sends.length, 0)
    const state = await f.state(member)
    assert.equal(state.entries[0].status, "pending")
    assert.equal(state.me.reserved, e.estimate)
  }
})
test("a member can cancel while a direct approval is still looking up the provider ID", async (t) => {
  const f = new Harness(t, { provider: "arr" })
  const { member, admin } = await f.users()
  const e = await f.request(member)
  f.upstream.onRead = async (route) => {
    if (route === "movie/lookup") await f.decide(member, e.id, "cancel")
  }
  await assert.rejects(f.decide(admin, e.id, "approve"), check("stale"))
  assert.equal(f.upstream.sends.length, 0)
  assert.equal((await f.state(member)).me.reserved, 0)
})
test("sign-out during an already sent POST preserves its receipt without duplicating the approval", async (t) => {
  const f = new Harness(t)
  const { member, admin } = await f.users()
  const e = await f.request(member)
  f.upstream.onSend = async () => {
    await f.call("sign-out-all", {}, admin)
  }
  await assert.rejects(f.decide(admin, e.id, "approve"), check(401))
  const state = await f.state(member)
  assert.equal(state.entries[0].status, "queued")
  assert.equal(state.entries[0].remoteId, 901)
  const replacement = await f.login()
  await assert.rejects(f.decide(replacement, e.id, "approve"), check("stale"))
  assert.equal(f.upstream.sends.length, 1)
})
test("a stale balance is remeasured before accepting a new request or approving a pending one", async (t) => {
  for (const stage of ["request", "approval"]) {
    const f = new Harness(t)
    const { member, admin } = await f.users(20)
    const e = await f.request(member)
    await f.decide(admin, e.id, "approve")
    const second = { ...film, id: "movie-2" }
    const waiting = stage === "approval" ? await f.request(member, second) : undefined
    f.upstream.movieRows = [{ id: 29, tmdbId: 1, hasFile: true, qualityProfileId: 4, sizeOnDisk: 15 * GB }]
    f.api.store.putRoom({ ...f.api.store.room("live"), lastSync: Date.now() - 120000 })
    if (waiting) await assert.rejects(f.decide(admin, waiting.id, "approve"), check("quota"))
    else await assert.rejects(f.request(member, second), check("quota"))
    assert.equal((await f.state(member)).me.used, 15 * GB)
    assert.equal(f.upstream.sends.length, 1)
  }
})
test("two approvals and a cancellation while the POST is in flight produce a single delivery", async (t) => {
  const f = new Harness(t)
  const { admin, member } = await f.users()
  const entry = await f.request(member)
  const entered = Promise.withResolvers<void>(),
    finish = Promise.withResolvers<void>()
  f.upstream.onSend = async () => {
    entered.resolve()
    await finish.promise
  }
  const approval = f.decide(admin, entry.id, "approve")
  await entered.promise
  assert.equal((await f.state(admin)).entries[0].status, "sending")
  await assert.rejects(f.decide(admin, entry.id, "approve"), check("stale"))
  await assert.rejects(f.decide(member, entry.id, "cancel"), check(409))
  finish.resolve()
  const e = await approval
  assert.equal(e.status, "queued")
  assert.equal(e.remoteId, 901)
  assert.deepEqual(f.upstream.sends, [
    {
      host: "overseerr.invalid",
      body: { mediaType: "movie", mediaId: 1, is4k: false, serverId: 0, profileId: 4, rootFolder: "/radarr" },
    },
  ])
  await assert.rejects(f.decide(admin, entry.id, "complete"), check(403))
})
test("read-only mode leaves approval pending, paused users cannot be approved", async (t) => {
  const f = new Harness(t, { writes: false })
  const { admin, member } = await f.users()
  const entry = await f.request(member)
  await assert.rejects(f.decide(admin, entry.id, "approve"), check("disabled"))
  f.api.config.writes = true
  await f.call("member", update((await f.state(member)).me, { access: "paused" }), admin)
  await assert.rejects(f.decide(admin, entry.id, "approve"), check(409))
  await f.decide(admin, entry.id, "decline")
  assert.equal(f.upstream.sends.length, 0)
})
test("missing delivery response and mismatched upstream profile hold storage until reconciled", async (t) => {
  for (const failure of ["failedPost", "wrongProfileResponse"] as const) {
    const f = new Harness(t)
    const { admin, member } = await f.users()
    const e = await f.request(member)
    f.upstream[failure] = true
    assert.equal((await f.decide(admin, e.id, "approve")).status, "attention")
    assert.equal((await f.state(member)).me.reserved, film.estimate)
    await assert.rejects(f.decide(admin, e.id, "approve"), check("stale"))
    assert.equal(f.upstream.sends.length, 1)
    f.upstream.movieRows = [{ ...movieRow(), qualityProfileId: 3 }]
    assert.equal((await f.sync(admin)).entries[0].status, "attention")
    f.upstream.movieRows = [movieRow()]
    assert.equal((await f.sync(admin)).entries[0].status, "ready")
    assert.equal((await f.state(member)).me.used, 8 * GB)
  }
})
test("an active upstream request blocks premature verification even before the media appears in Arr", async (t) => {
  const f = new Harness(t)
  const { admin, member } = await f.users()
  const e = await f.request(member)
  await f.decide(admin, e.id, "approve")
  await assert.rejects(f.decide(admin, e.id, "verify"), check("still_present"))
  f.upstream.requestStatus = 3
  assert.equal((await f.sync(admin)).entries[0].status, "declined")
  assert.equal((await f.state(member)).me.reserved, 0)
})
test("partial imports reserve the difference, final sizes replace estimates, upgrades block new requests", async (t) => {
  const f = new Harness(t)
  const { admin, member } = await f.users(10)
  const e = await f.request(member, show)
  await f.decide(admin, e.id, "approve")
  f.upstream.tvRows = [tvRow()]
  let current = await f.sync(admin)
  assert.deepEqual(
    [current.entries[0].status, current.entries[0].progress, current.server?.reserved, current.server?.used],
    ["queued", 50, 3 * GB, 4 * GB],
  )
  f.upstream.tvRows = [tvRow(4, 6 * GB)]
  current = await f.sync(admin)
  assert.equal(current.entries[0].status, "ready")
  assert.equal(remaining((await f.state(member)).me), 4 * GB)
  f.upstream.tvRows = [tvRow(4, 14 * GB)]
  await f.sync(admin)
  assert.equal(remaining((await f.state(member)).me), -4 * GB)
  await assert.rejects(f.request(member, film), check("quota"))
  const person = (await f.state(member)).me
  await f.call("member", update(person, { quota: 20 }), admin)
  assert.equal(remaining((await f.state(member)).me), 6 * GB)
})
test("removal can be withdrawn, and shared storage releases only the requester's charge", async (t) => {
  const f = new Harness(t)
  const { admin, member } = await f.users()
  const e = await f.request(member)
  await f.decide(admin, e.id, "approve")
  f.upstream.movieRows = [movieRow()]
  await f.sync(admin)
  await f.decide(member, e.id, "remove")
  assert.equal((await f.state(member)).me.used, 8 * GB)
  await assert.rejects(f.decide(admin, e.id, "verify"), check("still_present"))
  await f.decide(member, e.id, "restore")
  await f.decide(member, e.id, "remove")
  await f.call("pool", { capacity: 90 }, admin)
  await assert.rejects(f.decide(admin, e.id, "share"), check("pool"))
  await f.call("pool", { capacity: 98 }, admin)
  await f.decide(admin, e.id, "share")
  assert.equal((await f.state(member)).me.used, 0)
  assert.equal((await f.state(admin)).server?.shared, 8 * GB)
  await assert.rejects(f.request(admin), check("duplicate"))
  f.upstream.movieRows = []
  f.upstream.requestRemoved = true
  await f.decide(admin, e.id, "verify")
  assert.equal((await f.state(admin)).server?.shared, 0)
  assert.equal(f.upstream.sends.length, 1)
})
test("deleting a membership cancels pending requests and moves existing media to shared storage", async (t) => {
  const f = new Harness(t)
  const { admin, member } = await f.users()
  const movie = await f.request(member)
  await f.decide(admin, movie.id, "approve")
  f.upstream.movieRows = [movieRow()]
  await f.sync(admin)
  await f.request(member, show)
  await f.call("save", { id: "movie-3", saved: true }, member)
  await f.call("delete-account", { confirm: "DELETE" }, member)
  await assert.rejects(f.state(member), check(401))
  const s = await f.state(admin)
  assert.equal(s.entries.length, 1)
  assert.equal(s.entries[0].ownerId, "")
  assert.equal(s.entries[0].status, "shared")
  assert.equal(s.server?.shared, 8 * GB)
  assert(!JSON.stringify(s).includes(alice.username))
  assert.equal(f.api.store.one("SELECT COUNT(*) AS n FROM saved")?.n, 0)
  assert.equal((await f.state(await f.login(alice))).me.access, "pending")
})
test("direct Arr sends the validated folder, selected seasons and the actual quality ID", async (t) => {
  const f = new Harness(t, { provider: "arr" })
  const admin = await f.login()
  for (const req of [film, show]) {
    const e = await f.request(admin, req)
    const result = await f.decide(admin, e.id, "approve")
    assert.equal(result.remoteId, 955)
  }
  const [radarr, sonarr] = f.upstream.sends
  assert.equal(radarr.host, "radarr.invalid")
  assert.equal(radarr.body.qualityProfileId, 4)
  assert.equal(radarr.body.rootFolderPath, "/radarr")
  assert.deepEqual(radarr.body.addOptions, { searchForMovie: true })
  assert.equal(sonarr.host, "sonarr.invalid")
  assert.deepEqual(sonarr.body.seasons, [
    { seasonNumber: 1, monitored: true },
    { seasonNumber: 2, monitored: false },
  ])
  assert.equal(sonarr.body.rootFolderPath, "/sonarr")
  assert.equal(sonarr.body.qualityProfileId, 4)
})
test("a restarted server moves an interrupted delivery to review without a second POST", async (t) => {
  const f = new Harness(t)
  const admin = await f.login()
  const e = await f.request(admin)
  const before = { ...e, status: "sending", updated: Date.now() - 200_000 } as Entry
  f.api.store.putEntry("live", before)
  assert.equal((await f.sync(admin)).entries[0].status, "attention")
  assert.equal(f.upstream.sends.length, 0)
})
test("a failed service sync reports a safe warning, preserves profiles and clears on recovery", async (t) => {
  const f = new Harness(t)
  const { admin, member } = await f.users()
  f.upstream.disconnected = true
  const broken = await f.sync(admin)
  assert(broken.server?.error)
  assert(!JSON.stringify(broken).includes("Private upstream"))
  assert.equal(broken.profiles.length, 6)
  assert((await f.state(member)).warning)
  await assert.rejects(f.request(member), check("offline"))
  f.upstream.disconnected = false
  assert.equal((await f.sync(admin)).warning, undefined)
})
test("discovery tolerates a missing shelf, removes duplicates and excludes adult or invalid items", async (t) => {
  const f = new Harness(t)
  const token = await f.login()
  const full = result(await f.call("discover", {}, token)).catalog
  assert.equal(full.movies.length, 2)
  assert.equal(full.shows.length, 2)
  const results = result(await f.call("search", { query: "First" }, token)).results
  assert.deepEqual(
    results.map((m) => m.title),
    ["First Light"],
  )
  f.upstream.discoverMoviesFail = true
  const partial = result(await f.call("discover", {}, token)).catalog
  assert.equal(partial.movies.length, 0)
  assert.equal(partial.shows.length, 2)
  const feature = full.features[0]
  assert.equal(estimate(feature, (await f.state(token)).profiles[0]), 10 * GB)
})

test("US discovery limits subscription catalogs to the requested five and keeps foreign shows searchable", async (t) => {
  const h = new Harness(t)
  const admin = await h.login()
  const overseas = { ...series(1), originCountry: ["FR"], originalLanguage: "fr" }
  const unknown = { ...series(3), originCountry: undefined }
  h.upstream.providers = new Map([
    [8, [overseas, unknown, series(9), series(10)]],
    [350, [series(20), series(9)]],
    [9, [series(30)]],
    [15, [series(40)]],
    [337, [series(50)]],
  ])
  const [a, b] = await Promise.all([h.call("discover", {}, admin), h.call("discover", {}, admin)])
  const catalog = result(a).catalog
  assert.deepEqual(
    catalog.shows.map((i) => i.id),
    ["tv-9", "tv-20", "tv-30", "tv-40", "tv-50", "tv-10"],
  )
  assert.deepEqual(result(b).catalog, catalog)
  assert.equal(h.upstream.tvQueries.length, 5)
  assert.deepEqual(
    h.upstream.tvQueries.map((q) => q.get("watchProviders")),
    ["8", "350", "9", "15", "337"],
  )
  assert.deepEqual(
    catalog.streaming?.map((s) => s.name),
    ["Netflix", "Apple TV", "Prime Video", "Hulu", "Disney+"],
  )
  assert.deepEqual(catalog.streaming?.[1].ids, ["tv-20", "tv-9"])
  assert(!catalog.features.some((m) => m.id === "tv-1"))
  assert(
    h.upstream.tvQueries.every(
      (q) =>
        q.get("sortBy") === "popularity.desc" && q.get("watchRegion") === "US" && q.get("language") === "en",
    ),
  )
  const match = result(await h.call("search", { query: "North Star" }, admin)).results
  assert.equal(match[0].id, "tv-1")
})
test("a provider outage never falls back to global shows or breaks movie discovery", async (t) => {
  const h = new Harness(t)
  h.upstream.providers = new Map()
  const catalog = result(await h.call("discover", {}, await h.login())).catalog
  assert.equal(catalog.shows.length, 0)
  assert(catalog.movies.length > 0)
  assert(catalog.features.every((i) => i.kind === "movie"))
})
