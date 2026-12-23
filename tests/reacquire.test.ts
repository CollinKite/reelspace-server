import test, { type TestContext } from "node:test"
import assert from "node:assert/strict"
import { GB, freeSeasons, type RemovedUnit } from "../src/lib/model"
import { Harness, film, show, result, check, grant, update } from "./fixture"
import { movie, series, standalone, alice } from "./upstream"

async function setup(t: TestContext, direct = false, legacy = false) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() })
  const h = new Harness(t, {
    ...(direct ? standalone : {}),
    inventoryUrl: "http://inventory.invalid",
    autoStorage: true,
  })
  h.upstream.snapshot = {
    version: 1,
    total: 500 * GB,
    free: 150 * GB,
    allocated: GB,
    missing: 0,
    files: 1,
    items: [
      {
        key: 88,
        tmdbId: 88,
        title: "Remaining",
        year: 2023,
        kind: "movie",
        added: 1697000000000,
        synopsis: "Test",
        bytes: GB,
        files: 1,
        seasons: [],
      },
    ],
  }
  h.upstream.movieRows = [
    {
      id: 121,
      tmdbId: 1,
      qualityProfileId: 4,
      rootFolderPath: "/radarr",
      hasFile: false,
      monitored: false,
      sizeOnDisk: 0,
    },
  ]
  h.upstream.tvRows = [
    {
      id: 131,
      tmdbId: 1,
      tvdbId: 201,
      qualityProfileId: 4,
      rootFolderPath: "/sonarr",
      monitored: true,
      seasons: [
        {
          seasonNumber: 1,
          monitored: true,
          statistics: { totalEpisodeCount: 4, episodeFileCount: 0, sizeOnDisk: 0 },
        },
        {
          seasonNumber: 2,
          monitored: false,
          statistics: { totalEpisodeCount: 3, episodeFileCount: 0, sizeOnDisk: 0 },
        },
      ],
    },
  ]
  h.upstream.episodes = Array.from({ length: 7 }, (_, i) => ({
    id: 500 + i,
    seriesId: 131,
    seasonNumber: i < 4 ? 1 : 2,
    episodeNumber: i < 4 ? i + 1 : i - 3,
    monitored: i >= 4,
    hasFile: false,
    airDateUtc: "2025-01-02T00:00:00Z",
  }))
  const admin = await h.login()
  const invite = result(await h.call("invite", { ...grant, email: alice.email }, admin))
  const member = await h.login(alice, invite.code)
  await h.sync(admin)
  const removed = Date.now() - 86400000
  for (const id of ["movie-1", "tv-1"]) {
    const media = await h.api.media.detail(id)
    const record: RemovedUnit = {
      id: "historic" + id,
      legacy,
      media,
      added: removed - 86400000,
      removed,
      bytes: 10 * GB,
      files: 1,
      season: id === "tv-1" ? 1 : undefined,
    }
    h.api.store.run(
      "INSERT INTO removed_media VALUES(?,?,?,?)",
      record.id,
      "live",
      removed,
      JSON.stringify(record),
    )
  }
  const details = async (id: string, token = member) => result(await h.call("details", { id }, token)).media
  return { h, admin, member, removed, details }
}
test("stale movie availability becomes an approved single Radarr search, preserving the removed record", async (t) => {
  const { h, admin, member, details, removed } = await setup(t)
  await h.call("member", update((await h.state(member)).me, { autoApprove: true }), admin)
  h.upstream.titles.set("movie/1", {
    ...movie(1),
    mediaInfo: {
      status: 5,
      requests: [{ status: 2, createdAt: new Date(removed - 86400000).toISOString() }],
    },
  })
  const media = await details("movie-1")
  assert.equal(media.external, undefined)
  assert.deepEqual(media.recovery, { profileId: 4, seasons: [] })
  assert(!JSON.stringify(media).includes("/radarr"))
  const e = await h.request(member, film)
  assert(e.reacquire)
  assert.equal(e.status, "pending")
  assert.equal(e.autoApproved, undefined)
  assert.equal(h.upstream.sends.length, 0)
  await assert.rejects(h.decide(member, e.id, "approve"), check(403))
  const both = await Promise.allSettled([h.decide(admin, e.id, "approve"), h.decide(admin, e.id, "approve")])
  assert.equal(both.filter((r) => r.status === "fulfilled").length, 1)
  assert.deepEqual(h.upstream.sends, [
    { host: "radarr.invalid", body: { name: "MoviesSearch", movieIds: [121] } },
  ])
  assert.equal((await h.state(member)).me.reserved, 10 * GB)
  assert.equal(result(await h.call("archive", {}, member)).archive.length, 2)
  h.upstream.movieRows[0].hasFile = true
  h.upstream.movieRows[0].sizeOnDisk = 8 * GB
  await h.sync(admin)
  assert.equal((await h.state(member)).me.used, 8 * GB)
  assert.equal((await h.state(member)).me.reserved, 0)
})
test("two users try to restore season 1 together. One reservation and only four target episodes are sent", async (t) => {
  const { h, admin, member, details } = await setup(t)
  h.upstream.titles.set("tv/1", {
    ...series(1),
    mediaInfo: { status: 5, seasons: [{ seasonNumber: 1, status: 5 }] },
  })
  const media = await details("tv-1")
  assert.deepEqual(media.recovery, { profileId: 4, seasons: [1] })
  assert.deepEqual(
    freeSeasons(media, await h.state(member)).map((s) => s.number),
    [1, 2],
  )
  await assert.rejects(h.request(member, { ...show, seasons: [1, 2] }), check("season"))
  const pair = await Promise.allSettled([h.request(member, show), h.request(admin, show)])
  assert.equal(pair.filter((r) => r.status === "fulfilled").length, 1)
  const state = await h.state(admin)
  assert.equal(state.entries.length, 1)
  assert.equal(state.server?.reserved, 7 * GB)
  const e = state.entries[0]
  h.upstream.tvQueue.push({ seriesId: 131, sizeleft: 123 })
  await assert.rejects(h.decide(admin, e.id, "approve"), check("stale"))
  assert.equal(h.upstream.sends.length, 0)
  h.upstream.tvQueue = []
  await h.decide(admin, e.id, "approve")
  assert.deepEqual(h.upstream.sends, [
    { host: "sonarr.invalid", body: { name: "EpisodeSearch", episodeIds: [500, 501, 502, 503] } },
  ])
  assert.equal(h.upstream.episodes[4].monitored, true)
})
test("a failed or empty search remains reserved until an admin verifies no file, search or queue remains", async (t) => {
  const { h, admin, member } = await setup(t)
  const e = await h.request(member, film)
  await h.decide(admin, e.id, "approve")
  await assert.rejects(h.decide(admin, e.id, "verify"), check("still_present"))
  t.mock.timers.tick(1000000)
  const s = await h.sync(admin)
  assert.equal(s.entries[0].status, "attention")
  assert.equal((await h.state(member)).me.reserved, 10 * GB)
  h.upstream.commands[0].status = "failed"
  await assert.rejects(h.decide(admin, e.id, "verify"), check("in_flight"))
  t.mock.timers.tick(1000000)
  h.upstream.movieQueue.push({ movieId: 121, sizeleft: 64 })
  await assert.rejects(h.decide(admin, e.id, "verify"), check("still_present"))
  h.upstream.movieQueue = []
  const result = await h.decide(admin, e.id, "verify")
  assert.equal(result.status, "removed")
  assert.equal((await h.state(member)).me.reserved, 0)
  assert.equal(h.upstream.sends.length, 1)
})
test("legacy records are available only to admins. Newer requests and mismatched roots block re-delivery", async (t) => {
  const { h, admin, member, details } = await setup(t, false, true)
  assert.equal((await details("movie-1")).recovery, undefined)
  await assert.rejects(h.request(member, film), check("duplicate"))
  assert((await details("movie-1", admin)).recovery)
  h.upstream.titles.set("movie/1", {
    ...movie(1),
    mediaInfo: { status: 3, requests: [{ status: 2, createdAt: new Date().toISOString() }] },
  })
  assert.equal((await details("movie-1", admin)).recovery, undefined)
  await assert.rejects(h.request(admin, film), check("duplicate"))
  h.upstream.titles.clear()
  h.upstream.movieRows[0].rootFolderPath = "/elsewhere"
  await assert.rejects(h.request(admin, film), check("profile"))
  assert.equal(h.upstream.sends.length, 0)
})
test("profile drift, new episodes, an active search or a duplicate prevent a targeted search", async (t) => {
  const { h, member, admin, details } = await setup(t)
  h.upstream.episodes[0].monitored = true
  assert.equal((await details("tv-1")).recovery, undefined)
  await assert.rejects(h.request(member, show), check("duplicate"))
  h.upstream.episodes[0].monitored = false
  h.upstream.episodes[0].hasFile = true
  await assert.rejects(h.request(member, show), check("duplicate"))
  h.upstream.episodes[0].hasFile = false
  h.upstream.commands.push({ id: 1, name: "SeasonSearch", status: "started" })
  await assert.rejects(h.request(member, show), check("duplicate"))
  h.upstream.commands = []
  h.upstream.tvRows[0].qualityProfileId = 3
  await assert.rejects(h.request(member, show), check("profile"))
  h.upstream.tvRows[0].qualityProfileId = 4
  const e = await h.request(member, show)
  h.upstream.episodes[0].hasFile = true
  await assert.rejects(h.decide(admin, e.id, "approve"), check("stale"))
  assert.equal(h.upstream.sends.length, 0)
})
test("stale processing needs dated previous removal and an independent complete, empty request list", async (t) => {
  const { h, member, details, removed } = await setup(t)
  const createdAt = new Date(removed - 40 * 86400000).toISOString()
  const updatedAt = new Date(removed - 3600000).toISOString()
  const stale = {
    status: 3,
    requests: [],
    downloadStatus: [],
    downloadStatus4k: [],
    seasons: [{ seasonNumber: 1, status: 3, createdAt, updatedAt }],
  }
  h.upstream.titles.set("tv/1", { ...series(1), mediaInfo: stale })
  h.upstream.requestPage = { pageInfo: { results: 1 }, results: [] }
  assert.equal((await details("tv-1")).recovery, undefined)
  await assert.rejects(h.request(member, show), check("duplicate"))
  h.upstream.requestPage = {
    pageInfo: { results: 1 },
    results: [
      {
        id: 104,
        createdAt,
        status: 1,
        media: { mediaType: "tv", tmdbId: 1 },
        seasons: [{ seasonNumber: 1, status: 1 }],
      },
    ],
  }
  assert.equal((await details("tv-1")).recovery, undefined)
  h.upstream.requestPage = { pageInfo: { results: 0 }, results: [] }
  const open = await details("tv-1")
  assert.deepEqual(open.recovery?.seasons, [1])
  h.upstream.titles.set("tv/1", {
    ...series(1),
    mediaInfo: { ...stale, downloadStatus: [{ progress: 0.3 }] },
  })
  assert.equal((await details("tv-1")).recovery, undefined)
  h.upstream.titles.set("tv/1", {
    ...series(1),
    mediaInfo: { ...stale, seasons: [{ ...stale.seasons[0], updatedAt: new Date().toISOString() }] },
  })
  assert.equal((await details("tv-1")).recovery, undefined)
  assert.equal(h.upstream.sends.length, 0)
})
test("catalog and Sonarr episode counts must match and the app identifies the blocked season", async (t) => {
  const { h, member, details } = await setup(t)
  h.upstream.episodes.shift()
  const item = await details("tv-1")
  assert.deepEqual(item.episodeMismatch, [1])
  assert.deepEqual(
    freeSeasons(item, await h.state(member)).map((s) => s.number),
    [2],
  )
  await assert.rejects(h.request(member, show), check("duplicate"))
  assert.equal(h.upstream.sends.length, 0)
})

test("the standalone Arr connection also supports approved re-requests", async (t) => {
  const { h, member, admin } = await setup(t, true)
  const e = await h.request(member, show)
  assert(e.reacquire)
  await h.decide(admin, e.id, "approve")
  assert.equal(h.upstream.sends[0].body.name, "EpisodeSearch")
})
