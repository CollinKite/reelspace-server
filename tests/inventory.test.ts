import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test, { type TestContext } from "node:test"
import { GB, unassigned, freeSeasons, type State } from "../src/lib/model"
import { readConfig } from "../src/server/config"
import { importHistory, pastEvents } from "../src/server/past-import"
import { Harness, check, film, result, show, grant } from "./fixture"
import { alice, bob, owner } from "./upstream"

const base = {
  title: "First Light",
  year: 2024,
  added: 1697000000000,
  synopsis: "From the home library.",
  key: 112,
  tmdbId: 1,
}
const movie = { ...base, kind: "movie", bytes: 12 * GB, files: 1, seasons: [] }
const series = {
  ...base,
  key: 113,
  tvdbId: 201,
  kind: "tv",
  title: "North Star",
  bytes: 9 * GB,
  files: 4,
  seasons: [{ number: 1, bytes: 9 * GB, episodes: 4, files: 4 }],
}
export const mediaVolume = {
  version: 1,
  total: 500 * GB,
  free: 110 * GB,
  allocated: 21 * GB,
  missing: 0,
  files: 5,
  items: [movie, series],
}
const indexSettings = { inventoryUrl: "http://inventory.invalid", autoStorage: true }
function setup(t: TestContext) {
  const h = new Harness(t, indexSettings)
  h.upstream.snapshot = structuredClone(mediaVolume)
  h.upstream.tvRows = [
    {
      id: 300,
      tvdbId: 201,
      tmdbId: 1,
      qualityProfileId: 4,
      monitored: true,
      seasons: [
        {
          seasonNumber: 1,
          monitored: true,
          statistics: { episodeCount: 4, totalEpisodeCount: 4, episodeFileCount: 4, sizeOnDisk: 9 * GB },
        },
        {
          seasonNumber: 2,
          monitored: false,
          statistics: { episodeCount: 3, totalEpisodeCount: 3, episodeFileCount: 0 },
        },
      ],
    },
  ]
  return h
}
function assign(s: State, params: Record<string, unknown> = {}) {
  const member = s.users!.find((p) => !p.owner)!
  return {
    id: "movie-1",
    seasons: [],
    bytes: 12 * GB,
    person: member.id,
    revision: member.revision,
    ...params,
  }
}
test("inventory requires explicit live mode and a dedicated reader", () => {
  assert.throws(() => readConfig({ AUTO_STORAGE: "true" }))
  assert.throws(() => readConfig({ PLEX_INVENTORY_URL: indexSettings.inventoryUrl }))
})
test("imports Plex-only movies and TV seasons exactly once, never charging a requester", async (t) => {
  const h = setup(t)
  const { admin, member } = await h.users()
  const state = await h.sync(admin)
  assert.equal(state.library?.files, 5)
  assert.equal(state.library?.bytes, 21 * GB)
  assert.equal(state.library?.episodes, 4)
  assert.equal(state.server?.capacity, 100 * GB)
  assert.equal(unassigned(state.server!), 10 * GB)
  assert.equal(state.server?.used, 0)
  assert.equal(state.server?.shared, 0)
  assert.equal(state.history?.filter((e) => e.action === "Imported Plex library").length, 1)
  const again = await h.sync(admin)
  assert.equal(again.entries.length, 0)
  const user = await h.state(member)
  assert.equal(user.me.used, 0)
  assert.equal(user.server, undefined)
  assert.equal(user.availability["movie-1"], "available")
  assert.equal(user.availability["tv-1"], "partial")
  assert.equal(user.seriesProfiles["tv-1"], 4)
  const titles = result(await h.call("library", {}, member)).library
  assert.equal(titles.length, 2)
  assert.equal(titles.find((t) => t.media.kind === "movie")?.profileId, undefined)
  assert.equal(titles.find((t) => t.media.kind === "tv")?.profileName, "HD-1080p")
  assert.equal(result(await h.call("discover", {}, member)).catalog.library?.length, 2)
  const details = result(await h.call("details", { id: "movie-1" }, member)).media
  assert.match(details.plexUrl!, /metadata%2F112$/)
  assert.equal(result(await h.call("search", { query: "first" }, member)).results.length, 1)
  const tv = result(await h.call("details", { id: "tv-1" }, member)).media
  assert.deepEqual(
    freeSeasons(tv, user).map((s) => s.number),
    [2],
  )
  await assert.rejects(h.request(member, film), check("duplicate"))
  await assert.rejects(h.request(member, show), check("duplicate"))
  await h.request(member, { ...show, seasons: [2], estimate: 5.3 * GB })
  assert.equal(h.upstream.sends.length, 0)
  await assert.rejects(h.call("library", {}, await h.login(bob)), check(403))
  await assert.rejects(h.call("library"), check(401))
})
test("disk-only images require an exact file, path and size match, with no path disclosure", async (t) => {
  const h = setup(t)
  const path = "/radarr/Demo.iso"
  h.upstream.movieRows = [
    {
      tmdbId: 11,
      id: 111,
      title: "Disc edition",
      year: 2001,
      qualityProfileId: 4,
      hasFile: true,
      movieFile: { size: 6 * GB, path },
    },
  ]
  const match = createHash("sha256").update(path).digest("hex")
  h.upstream.snapshot = {
    ...mediaVolume,
    fragments: 3 * GB,
    extras: [
      { bytes: 6 * GB, allocated: 6 * GB, format: "ISO", match },
      { bytes: 2 * GB, allocated: 2 * GB, format: "MP4", match: "0".repeat(64) },
    ],
  }
  const admin = await h.login()
  const state = await h.state(admin)
  assert.equal(state.library?.movies, 2)
  assert.equal(state.library?.diskOnly, 1)
  assert.equal(state.library?.bytes, 27 * GB)
  assert.equal(state.server?.volume?.fragments, 3 * GB)
  assert.equal(state.server?.volume?.unmatched, 2 * GB)
  const title = result(await h.call("details", { id: "movie-11" }, admin)).media
  assert.equal(title.diskFormat, "ISO")
  assert.equal(title.plexUrl, undefined)
  const library = result(await h.call("library", {}, admin)).library
  assert(!JSON.stringify(library).includes(path))
  assert(!JSON.stringify(library).includes(match))
  await assert.rejects(h.request(admin, { ...film, id: "movie-11" }), check("duplicate"))
})
test("the smaller free-space reading wins, queue duplicates are reserved once, and manual caps cannot exceed the safe pool", async (t) => {
  const h = setup(t)
  h.upstream.free = 100 * GB
  h.upstream.tvQueue = [
    { seriesId: 10, sizeleft: 4 * GB, downloadId: "x" },
    { seriesId: 10, sizeleft: 3 * GB, downloadId: "x" },
  ]
  const admin = await h.login()
  const state = await h.state(admin)
  assert.equal(state.server!.capacity, 86 * GB)
  assert.equal(state.server!.volume!.externalPending, 4 * GB)
  await assert.rejects(h.call("pool", { capacity: 87 }, admin), check("pool"))
  const cap = result(await h.call("pool", { capacity: 65 }, admin)).state
  assert.equal(cap.server!.capacity, 65 * GB)
  assert.equal(cap.server!.volume!.automatic, false)
  const auto = result(await h.call("pool", { automatic: true }, admin)).state
  assert.equal(auto.server!.capacity, 86 * GB)
  h.upstream.snapshot = { ...mediaVolume, free: 45 * GB }
  const low = await h.sync(admin)
  assert.equal(low.server!.capacity, 31 * GB)
  assert.equal(unassigned(low.server!), -29 * GB)
  assert.equal(low.me.quota, 60 * GB)
  await assert.rejects(h.call("add", { ...grant, plexId: String(alice.id) }, admin), check("pool"))
  h.upstream.snapshot = { ...mediaVolume, free: 5 * GB }
  const empty = await h.sync(admin)
  assert.equal(empty.server!.capacity, 0)
})
test("failed, malformed and empty scans keep the last complete list and freeze additional commitments", async (t) => {
  const h = setup(t)
  const admin = await h.login()
  for (const snapshot of [
    undefined,
    { ...mediaVolume, files: 20 },
    { ...mediaVolume, items: [], files: 0 },
  ]) {
    h.upstream.snapshot = snapshot
    const stale = await h.sync(admin)
    assert.ok(stale.warning)
    assert.equal(stale.library?.files, 5)
    assert.equal(result(await h.call("library", {}, admin)).library.length, 2)
    await assert.rejects(
      h.call("invite", { ...grant, email: "away@example.test" }, admin),
      check("inventory"),
    )
  }
  h.upstream.snapshot = mediaVolume
  assert.equal((await h.sync(admin)).warning, undefined)
  assert.equal(
    (await h.call("invite", { ...grant, email: "away@example.test" }, admin)).body !== undefined,
    true,
  )
})
test("new files block approval even inside the 60-second refresh window", async (t) => {
  const h = setup(t)
  const admin = await h.login()
  const entry = await h.request(admin, { ...film, id: "movie-2" })
  h.upstream.snapshot = {
    ...mediaVolume,
    items: [...mediaVolume.items, { ...movie, key: 12, tmdbId: 2 }],
    files: 6,
  }
  await assert.rejects(h.decide(admin, entry.id, "approve"), check("duplicate"))
  assert.equal(h.upstream.sends.length, 0)
})
test("only admins can assign existing media, with exact byte charges, exclusive claims and a safe return to shared storage", async (t) => {
  const h = setup(t)
  const { admin, member } = await h.users()
  const state = await h.state(admin)
  const data = assign(state)
  await assert.rejects(h.call("assign", data, member), check(403))
  await assert.rejects(h.call("assign", { ...data, bytes: 1 }, admin), check("stale"))
  const accepted = result(await h.call("assign", data, admin)).state
  assert.equal(accepted.server?.capacity, 112 * GB)
  assert.equal(accepted.server?.used, 12 * GB)
  assert.equal(accepted.server?.volume?.credited, 12 * GB)
  assert.equal((await h.state(member)).me.used, 12 * GB)
  await assert.rejects(h.call("assign", data, admin), check("duplicate"))
  const assigned = accepted.entries[0]
  assert.equal(assigned.origin, "plex")
  await h.decide(member, assigned.id, "remove")
  await assert.rejects(h.decide(admin, assigned.id, "verify"), check("still_present"))
  await h.decide(admin, assigned.id, "share")
  const kept = await h.state(admin)
  assert.equal(kept.entries[0].returnedToShared, true)
  assert.equal(kept.server?.capacity, 100 * GB)
  assert.equal(kept.server?.used, 0)
  assert.equal(kept.availability["movie-1"], "available")
  assert.equal(h.upstream.sends.length, 0)
  assert.equal((await h.call("assign", data, admin)).body !== undefined, true)
})
test("a larger existing season needs explicit consent to raise a member’s quota", async (t) => {
  const h = setup(t)
  const { admin, member } = await h.users(3)
  const data = assign(await h.state(admin), { id: "tv-1", seasons: [1], bytes: 9 * GB })
  await assert.rejects(h.call("assign", data, admin), check("quota"))
  await assert.rejects(h.call("assign", { ...data, quota: 20 }, admin), check("stale"))
  await h.call("assign", { ...data, quota: 9 }, admin)
  const after = await h.state(member)
  assert.equal(after.me.quota, 9 * GB)
  assert.equal(after.me.used, 9 * GB)
  assert.equal(after.entries[0].profileId, 4)
  assert.deepEqual(after.entries[0].seasonBytes, { "1": 9 * GB })
  h.upstream.snapshot = { ...mediaVolume, files: 1, items: [movie] }
  const missing = await h.sync(admin)
  assert.equal(missing.entries[0].status, "attention")
  assert.equal(missing.users?.find((p) => !p.owner)?.used, 9 * GB)
  assert.equal(missing.server?.volume?.credited, 0)
  assert.equal((await h.login(owner)).length > 0, true)
})

const day = 86400000
function advance(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() })
  return () => t.mock.timers.tick(46_000)
}
test("admin review separates watch and resume by season, respects import dates and never exposes viewers to members", async (t) => {
  const h = setup(t)
  const now = Date.now()
  const prior = now - 70 * day
  h.upstream.activity = {
    version: 1,
    truncated: false,
    events: [
      {
        name: "Demo viewer",
        at: prior,
        mediaId: "movie-1",
        kind: "movie",
        title: "First Light",
        event: "watched",
        secret: "private",
      },
      {
        name: "Another viewer",
        at: now - day,
        mediaId: "tv-1",
        kind: "tv",
        title: "North Star",
        season: 1,
        episode: 1,
        event: "watched",
      },
      {
        name: "Demo viewer",
        at: prior,
        mediaId: "tv-1",
        kind: "tv",
        title: "North Star",
        season: 1,
        episode: 2,
        event: "resume",
        percent: 42,
      },
      {
        name: "Demo viewer",
        at: now,
        mediaId: "tv-1",
        kind: "tv",
        title: "North Star",
        season: 2,
        episode: 2,
        event: "watched",
      },
    ],
  }
  h.upstream.seriesFiles = Array.from({ length: 4 }, () => ({
    seriesId: 300,
    seasonNumber: 1,
    size: 2.25 * GB,
    dateAdded: new Date(prior).toISOString(),
  }))
  h.upstream.movieRows = [
    {
      id: 3,
      qualityProfileId: 4,
      tmdbId: 1,
      movieFile: { size: 12 * GB, dateAdded: new Date(now).toISOString() },
    },
  ]
  const { admin, member } = await h.users()
  await h.sync(admin)
  const report = result(await h.call("review", {}, admin)).review
  assert.equal(report.units.length, 2)
  const tv = report.units.find((u) => u.season === 1)!
  assert.equal(tv.viewers, 2)
  assert.equal(tv.plays, 1)
  assert.equal(tv.lastPlayed, now - day)
  assert.equal(tv.reason, "resume")
  assert.equal(tv.imported, prior)
  assert.equal(report.units.find((u) => u.media.kind === "movie")!.reason, "new")
  assert.equal(report.events.length, 4)
  assert(!JSON.stringify(report).includes("private"))
  await assert.rejects(h.call("review", {}, member), check(403))
  await assert.rejects(h.call("review"), check(401))
  await assert.rejects(
    h.call("protection", { id: tv.id, rule: "keep", revision: tv.revision }, member),
    check(403),
  )
  for (const action of ["state", "library", "discover", "archive"])
    assert(!JSON.stringify(await h.call(action, {}, member)).includes("Demo viewer"))
  assert(!JSON.stringify(h.api.store.all("SELECT data FROM holdings")).includes("Demo viewer"))
  const owner = h.api.store.authenticate(admin, `web:${h.api.plex.clientID("test-web-browser-1234")}`)
  h.upstream.onActivity = () => h.api.store.run("DELETE FROM sessions WHERE hash=?", owner.sessionHash!)
  await assert.rejects(h.call("review", {}, admin), check(401))
})
test("review protection survives sync, ignores stale overwrites, postpones by 30 days, and never deletes", async (t) => {
  const h = setup(t)
  const admin = await h.login()
  const load = async () => result(await h.call("review", {}, admin)).review
  const first = (await load()).units.find((u) => u.media.id === "movie-1")!
  assert.equal(first.reason, "eligible")
  const update = async (revision: number, rule: string) =>
    result(await h.call("protection", { id: first.id, revision, rule }, admin)).review.units.find(
      (u) => u.id === first.id,
    )!
  const kept = await update(first.revision, "keep")
  assert.equal(kept.reason, "protected")
  await h.sync(admin)
  assert.equal((await load()).units.find((u) => u.id === first.id)?.reason, "protected")
  await assert.rejects(update(first.revision, "clear"), check("stale"))
  const later = await update(kept.revision, "later")
  assert.equal(later.reason, "later")
  assert.ok(later.reviewAfter! > Date.now() + 29 * day)
  assert.equal((await update(later.revision, "clear")).reason, "eligible")
  h.upstream.activity = undefined
  assert((await load()).units.every((u) => u.reason === "uncertain"))
  h.upstream.activity = { version: 1, truncated: true, events: [] }
  assert((await load()).units.every((u) => u.reason === "uncertain"))
  h.upstream.snapshot = undefined
  await h.sync(admin)
  assert((await load()).units.every((u) => u.reason === "offline"))
  assert.equal(h.upstream.sends.length, 0)
  assert.equal(h.api.store.inventory("live").length, 2)
})
test("manual verification waits for two healthy scans of an empty unmonitored Radarr listing", async (t) => {
  const tick = advance(t)
  const h = setup(t)
  const { admin, member } = await h.users()
  const me = (await h.state(admin)).me
  const data = assign(await h.state(admin), { person: me.id, revision: me.revision })
  const entry = result(await h.call("assign", data, admin)).state.entries[0]
  await h.decide(admin, entry.id, "remove")
  await assert.rejects(h.decide(member, entry.id, "verify"), check(403))
  await assert.rejects(h.decide(admin, entry.id, "verify"), (err: Error) => {
    assert.match(err.message, /still in Plex/i)
    assert.match(err.message, /Move to shared/)
    return true
  })
  assert.equal((await h.state(admin)).me.used, 12 * GB)
  h.upstream.snapshot = { ...mediaVolume, files: 4, items: [series], free: 122 * GB }
  h.upstream.movieRows = [
    { id: 19, tmdbId: 1, monitored: false, hasFile: false, sizeOnDisk: 0, qualityProfileId: 4 },
  ]
  const checking = await h.decide(admin, entry.id, "verify")
  assert.equal(checking.status, "removal")
  assert.equal(checking.verifyAfter, Date.now() + 40_000)
  assert.match(checking.note || "", /second check/i)
  assert.equal((await h.state(admin)).me.used, 12 * GB)
  assert.equal((await h.decide(admin, entry.id, "verify")).verifyAfter, checking.verifyAfter)
  await assert.rejects(h.decide(admin, entry.id, "share"), check("inventory"))
  await assert.rejects(h.decide(admin, entry.id, "restore"), check("inventory"))
  assert.equal(result(await h.call("archive", {}, admin)).archive.length, 0)
  tick()
  const done = await h.decide(admin, entry.id, "verify")
  assert.equal(done.status, "removed")
  assert.equal(done.verifyAfter, undefined)
  assert.equal((await h.state(admin)).me.used, 0)
  await h.sync(admin)
  const history = result(await h.call("archive", {}, admin)).archive
  assert.equal(history.length, 1)
  assert.equal(history[0].bytes, 12 * GB)
  assert.equal(h.upstream.sends.length, 0)
})

test("manual verification holds monitored or queued titles and a lost scan resets the confirmation clock", async (t) => {
  const tick = advance(t)
  const h = setup(t)
  const { admin, member } = await h.users()
  const entry = result(await h.call("assign", assign(await h.state(admin)), admin)).state.entries[0]
  await h.decide(member, entry.id, "remove")
  const gone = { ...mediaVolume, files: 4, items: [series], free: 122 * GB }
  h.upstream.snapshot = gone
  const listing = { id: 19, tmdbId: 1, monitored: true, hasFile: false, sizeOnDisk: 0, qualityProfileId: 4 }
  h.upstream.movieRows = [listing]
  await assert.rejects(h.decide(admin, entry.id, "verify"), check("still_present"))
  tick()
  h.upstream.movieRows = [{ ...listing, monitored: false }]
  h.upstream.movieQueue = [{ movieId: 19, sizeleft: GB }]
  await assert.rejects(h.decide(admin, entry.id, "verify"), check("still_present"))
  h.upstream.movieQueue = []
  assert.ok((await h.decide(admin, entry.id, "verify")).verifyAfter)
  tick()
  h.upstream.snapshot = undefined
  await assert.rejects(h.decide(admin, entry.id, "verify"), check("inventory"))
  h.upstream.snapshot = gone
  tick()
  const afterFailure = await h.sync(admin)
  assert.notEqual(afterFailure.entries[0].status, "removed")
  assert.equal((await h.state(member)).me.used, 12 * GB)
  h.upstream.snapshot = mediaVolume
  const reappeared = await h.sync(admin)
  assert.equal(reappeared.entries[0].verifyAfter, undefined)
  assert.equal(reappeared.entries[0].inventoryHold, undefined)
  assert.equal(result(await h.call("archive", {}, admin)).archive.length, 0)
  assert.equal(h.upstream.sends.length, 0)
})

test("a movie deleted in Plex is charged through the first good scan and archived once after the second", async (t) => {
  const tick = advance(t)
  const h = setup(t)
  const { admin, member } = await h.users()
  await h.call("assign", assign(await h.state(admin)), admin)
  const entry = (await h.state(member)).entries[0]
  h.upstream.snapshot = { ...mediaVolume, files: 4, items: [series], free: 122 * GB }
  const first = await h.sync(admin)
  assert.equal(first.entries[0].status, "attention")
  assert.equal((await h.state(member)).me.used, 12 * GB)
  await h.sync(admin)
  assert.equal(result(await h.call("archive", {}, member)).archive.length, 0)
  tick()
  const second = await h.state(member)
  assert.equal(second.entries[0].status, "removed")
  assert.equal(second.entries[0].id, entry.id)
  assert.equal(second.me.used, 0)
  assert.equal(second.me.reserved, 0)
  assert.equal(second.availability["movie-1"], undefined)
  assert.equal((await h.sync(admin)).server?.capacity, 112 * GB)
  const archive = result(await h.call("archive", {}, member)).archive
  assert.equal(archive.length, 1)
  assert.equal(archive[0].media.id, "movie-1")
  assert.equal(archive[0].media.plexUrl, undefined)
  assert.equal(archive[0].bytes, 12 * GB)
  assert(!JSON.stringify(archive).includes(entry.ownerId))
  const again = await h.request(member, film)
  assert.notEqual(again.id, entry.id)
  assert.equal(again.status, "pending")
  assert.equal(h.upstream.sends.length, 0)
})
test("inconsistent, unmounted, monitored or queued files never release a claim and reappearance clears review", async (t) => {
  const tick = advance(t)
  const h = setup(t)
  const { admin, member } = await h.users()
  await h.call("assign", assign(await h.state(admin)), admin)
  const gone = { ...mediaVolume, files: 4, items: [series] }
  for (const failed of [undefined, { ...gone, missing: 1 }, { ...gone, unmatchedTV: GB }]) {
    h.upstream.snapshot = failed
    await h.sync(admin)
    tick()
    await h.sync(admin)
    assert.equal((await h.state(member)).me.used, 12 * GB)
  }
  h.upstream.snapshot = gone
  for (const row of [
    { hasFile: true, monitored: false },
    { hasFile: false, monitored: true },
    { hasFile: false, monitored: false },
  ]) {
    h.upstream.movieRows = [{ tmdbId: 1, id: 3, qualityProfileId: 4, ...row }]
    if (!row.monitored && !row.hasFile) h.upstream.movieQueue = [{ movieId: 3, sizeleft: GB }]
    await h.sync(admin)
    tick()
    await h.sync(admin)
    assert.equal((await h.state(member)).me.used, 12 * GB)
  }
  h.upstream.movieQueue = []
  await h.sync(admin)
  tick()
  h.upstream.snapshot = mediaVolume
  assert.equal((await h.sync(admin)).entries[0].status, "ready")
  assert.equal(result(await h.call("archive", {}, member)).archive.length, 0)
})
test("a deleted episode debits only measured remaining files and a whole lost season leaves other owners alone", async (t) => {
  const tick = advance(t)
  const h = setup(t)
  const second = { number: 2, bytes: 5 * GB, episodes: 3, files: 3 }
  const both = { ...series, files: 7, bytes: 14 * GB, seasons: [...series.seasons, second] }
  h.upstream.snapshot = { ...mediaVolume, files: 8, items: [movie, both] }
  const { admin, member } = await h.users()
  const before = await h.state(admin)
  await h.call("assign", assign(before, { id: "tv-1", seasons: [1], bytes: 9 * GB }), admin)
  await h.call(
    "assign",
    assign(before, {
      id: "tv-1",
      person: before.me.id,
      revision: before.me.revision,
      seasons: [2],
      bytes: 5 * GB,
    }),
    admin,
  )
  const partial = { ...series.seasons[0], episodes: 3, files: 3, bytes: 6 * GB }
  h.upstream.snapshot = {
    ...mediaVolume,
    files: 7,
    items: [movie, { ...both, files: 6, bytes: 11 * GB, seasons: [partial, second] }],
  }
  await h.sync(admin)
  const smaller = await h.state(member)
  assert.equal(smaller.me.used, 6 * GB)
  assert.equal(smaller.me.reserved, 0)
  assert.equal(smaller.seasonAvailability["tv-1"]["1"], "partial")
  assert.equal((await h.state(admin)).me.used, 5 * GB)
  h.upstream.snapshot = {
    ...mediaVolume,
    files: 4,
    items: [movie, { ...both, files: 3, bytes: 5 * GB, seasons: [second] }],
  }
  h.upstream.tvRows = [
    {
      id: 300,
      tvdbId: 201,
      qualityProfileId: 4,
      monitored: true,
      seasons: [{ seasonNumber: 1, monitored: true, statistics: { episodeFileCount: 0, sizeOnDisk: 0 } }],
    },
  ]
  h.upstream.episodes = [{ seriesId: 300, seasonNumber: 1, monitored: false, hasFile: false }]
  await h.sync(admin)
  assert.equal((await h.state(member)).me.used, 6 * GB)
  tick()
  const kept = await h.sync(admin)
  assert.equal(kept.me.used, 5 * GB)
  assert.equal((await h.state(member)).me.used, 0)
  assert.equal(result(await h.call("archive", {}, member)).archive[0].season, 1)
  assert.equal(h.upstream.sends.length, 0)
})
test("one season removed from a bundle retains the other season and its exact owner and claim", async (t) => {
  const tick = advance(t)
  const h = setup(t)
  h.upstream.tvRows = []
  const second = { number: 2, bytes: 5 * GB, episodes: 3, files: 3 }
  const both = { ...series, files: 7, bytes: 14 * GB, seasons: [...series.seasons, second] }
  h.upstream.snapshot = { ...mediaVolume, files: 8, items: [movie, both] }
  const { admin, member } = await h.users()
  await h.call("assign", assign(await h.state(admin), { id: "tv-1", seasons: [1, 2], bytes: 14 * GB }), admin)
  h.upstream.snapshot = mediaVolume
  await h.sync(admin)
  tick()
  const after = await h.state(member)
  assert.equal(after.me.used, 9 * GB)
  assert.deepEqual(after.entries[0].seasons, [1])
  assert.deepEqual(after.entries[0].seasonBytes, { "1": 9 * GB })
  assert.equal(result(await h.call("archive", {}, member)).archive[0].season, 2)
})

test("a shared season gets both episode checks without a member request, and is archived only once", async (t) => {
  const tick = advance(t)
  const h = setup(t)
  const { admin, member } = await h.users()
  await h.sync(admin)
  h.upstream.snapshot = { ...mediaVolume, files: 1, items: [movie] }
  h.upstream.tvRows = [
    {
      id: 300,
      tvdbId: 201,
      tmdbId: 1,
      qualityProfileId: 4,
      monitored: true,
      seasons: [{ seasonNumber: 1, monitored: true, statistics: { episodeFileCount: 0, sizeOnDisk: 0 } }],
    },
  ]
  h.upstream.episodes = [{ seriesId: 300, seasonNumber: 1, monitored: false, hasFile: false }]
  await h.sync(admin)
  const archive = async () => result(await h.call("archive", {}, member)).archive
  assert.equal((await archive()).length, 0)
  tick()
  await h.sync(admin)
  assert.equal((await archive()).length, 1)
  assert.equal((await archive())[0].season, 1)
  tick()
  await h.sync(admin)
  assert.equal((await archive()).length, 1)
  assert.equal((await h.state(member)).me.used, 0)
})
test("old file history excludes upgrades, later imports, queued or present files, and is private to admins", async (t) => {
  const h = setup(t)
  const { admin, member } = await h.users()
  await h.sync(admin)
  const store = h.api.store
  const event = (id: number, reason = "Manual", movieId = id) => ({
    id,
    movieId,
    eventType: "movieFileDeleted",
    date: "2025-03-01T00:00:00Z",
    sourceTitle: "private-release",
    data: { size: "10000", path: "private-path", reason },
  })
  const records = [
    event(1),
    event(2),
    event(3, "Upgrade"),
    event(4),
    event(5),
    event(6, "Unsupported"),
    { ...event(7, "Manual", 2), eventType: "downloadFolderImported", date: "2025-02-04T00:00:00Z" },
    { ...event(8, "Manual", 4), eventType: "downloadFolderImported", date: "2025-05-05T00:00:00Z" },
  ]
  const events = await pastEvents("movie", async (path) => {
    assert.match(path, /^history\?page=1&/)
    return { totalRecords: records.length, records }
  })
  assert(!JSON.stringify(events).includes("private-"))
  const movie = {
    items: [1, 2, 3, 4, 5, 6].map((id) => ({
      id,
      tmdbId: id,
      qualityProfileId: 4,
      title: "Old movie " + id,
      hasFile: false,
      monitored: false,
    })),
    queue: [{ id: 5, bytes: 5 }],
  }
  const tv = {
    items: [
      {
        id: 8,
        tmdbId: 8,
        tvdbId: 107,
        qualityProfileId: 4,
        title: "Former show",
        seasons: [1, 2].map((seasonNumber) => ({
          seasonNumber,
          statistics: { episodeFileCount: 0, sizeOnDisk: 0 },
        })),
      },
    ],
    queue: [],
  }
  const tvRecords = [1, 2, 3].map((id) => ({
    ...event(id, id === 3 ? "Upgrade" : "MissingFromDisk"),
    eventType: "episodeFileDeleted",
    episodeId: id,
    seriesId: 8,
    episode: { seasonNumber: id === 3 ? 2 : 1 },
  }))
  const episodes = await pastEvents("tv", async () => ({
    totalRecords: tvRecords.length,
    records: tvRecords,
  }))
  const run = () => importHistory(store, "live", { movie, tv }, [...events, ...episodes])
  assert.deepEqual(run(), { movies: 1, seasons: 1 })
  assert.deepEqual(run(), { movies: 0, seasons: 0 })
  const list = result(await h.call("archive", {}, admin)).archive
  assert.equal(list.length, 2)
  assert.equal(list.find((i) => i.media.id === "movie-2")?.imported, Date.parse("2025-02-04T00:00:00Z"))
  assert.equal(list.find((i) => i.media.id === "tv-8")?.files, 1)
  assert.equal(list.find((i) => i.media.id === "tv-8")?.bytes, 10000)
  assert(list.every((i) => i.legacy))
  assert(!JSON.stringify(list).includes("private-"))
  assert.deepEqual(result(await h.call("archive", {}, member)).archive, [])
  assert.equal((await h.state(admin)).entries.length, 0)
  assert.equal((await h.state(member)).me.used, 0)
  assert.equal(h.upstream.sends.length, 0)
  await assert.rejects(
    pastEvents("movie", async () => ({ totalRecords: 5, records: [] })),
    /Incomplete history/,
  )
})
