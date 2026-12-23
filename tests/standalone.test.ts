import assert from "node:assert/strict"
import test from "node:test"
import { GB } from "../src/lib/model"
import { Harness, grant, show, film, check, result } from "./fixture"
import { standalone, alice } from "./upstream"

test("standalone discovery filters unsafe titles, normalizes metadata and keeps the TMDB key server-side", async (t) => {
  const f = new Harness(t, standalone)
  const admin = await f.login()
  const state = await f.state(admin)
  assert.deepEqual(state.server?.services, ["Plex", "TMDB", "Radarr", "Sonarr"])
  assert.equal(state.profiles.length, 6)
  const { catalog } = result(await f.call("discover", {}, admin))
  assert.deepEqual(
    catalog.movies.map((m) => m.id),
    ["movie-1"],
  )
  assert.deepEqual(
    catalog.shows.map((m) => m.id),
    ["tv-1"],
  )
  const first = catalog.movies[0]
  assert.equal(first.year, 2024)
  assert.equal(first.poster, "https://image.tmdb.org/t/p/w500/example.jpg")
  assert.deepEqual(first.genres, ["Drama"])
  assert.equal(first.rating, 8.2)
  assert(!JSON.stringify({ catalog, state }).includes(standalone.direct!.readToken))
  for (const [query, expected] of [
    ["First", ["movie-1"]],
    ["North", ["tv-1"]],
    ["First&include_adult=true", []],
  ] as const) {
    assert.deepEqual(
      result(await f.call("search", { query }, admin)).results.map((m) => m.id),
      expected,
    )
  }
  assert.deepEqual(result(await f.call("search", { query: "First", page: 2 }, admin)).results, [])
  const { media } = result(await f.call("details", { id: show.id }, admin))
  assert.equal(media.runtime, 30)
  assert.equal(media.tvdbId, 201)
  assert.deepEqual(
    media.seasons?.map((s) => [s.number, s.episodes]),
    [
      [1, 4],
      [2, 3],
    ],
  )
  f.upstream.discoverMoviesFail = true
  assert.equal((await f.api.media.discover()).shows.length, 1)
  f.upstream.titles.set("/3/movie/1", { id: 2, title: "Wrong" })
  await assert.rejects(f.api.media.detail(film.id), check(404))
  f.upstream.titles.set("/3/movie/1", { id: 1, title: "Restricted", adult: true })
  await assert.rejects(f.api.media.detail(film.id), check(404))
  assert(!f.upstream.incoming.some((call) => call.host === "overseerr.invalid"))
})
test("standalone servers can invite, reserve, approve and reconcile without calling Overseerr", async (t) => {
  const f = new Harness(t, standalone)
  const admin = await f.login()
  assert.deepEqual(result(await f.call("directory", {}, admin)).directory, [])
  await assert.rejects(f.call("add", { ...grant, plexId: "101" }, admin), check(404))
  const invite = result(await f.call("invite", { ...grant, email: alice.email }, admin))
  const member = await f.login(alice, invite.code)
  assert.equal((await f.state(member)).me.access, "active")
  await assert.rejects(f.request(member, { ...film, profileId: 3 }), check("profile"))
  const movie = await f.request(member)
  const series = await f.request(member, show)
  assert.equal((await f.state(member)).me.reserved, 17 * GB)
  assert.equal(f.upstream.sends.length, 0)
  f.upstream.autoImport = true
  for (const entry of [series, movie])
    assert.equal((await f.decide(admin, entry.id, "approve")).status, "queued")
  assert.deepEqual(
    f.upstream.sends.map((x) => [x.host, x.body.rootFolderPath, x.body.qualityProfileId]),
    [
      ["sonarr.invalid", "/sonarr", 4],
      ["radarr.invalid", "/radarr", 4],
    ],
  )
  assert.deepEqual(f.upstream.sends[0].body.seasons, [
    { seasonNumber: 1, monitored: true },
    { seasonNumber: 2, monitored: false },
  ])
  assert.equal(f.upstream.sends[0].body.tvdbId, 201)
  assert.equal(f.upstream.sends[1].body.tmdbId, 1)
  await f.sync(admin)
  const s = (await f.state(member)).me
  assert.deepEqual([s.used, s.reserved], [8 * GB, 7 * GB])
  assert.equal((await f.api.media.detail(film.id)).external, "available")
  assert(!f.upstream.incoming.some((call) => call.host === "overseerr.invalid"))
})
test("standalone discovery checks existing media, missing profiles and inaccessible roots before reserving", async (t) => {
  const f = new Harness(t, standalone)
  const admin = await f.login()
  f.upstream.movieRows = [{ id: 55, qualityProfileId: 4, tmdbId: 1, hasFile: false }]
  assert.equal((await f.api.media.detail(film.id)).external, "requested")
  await assert.rejects(f.request(admin), check("duplicate"))
  f.upstream.movieRows = []
  f.upstream.profileMissing = true
  await assert.rejects(f.request(admin), check("profile"))
  f.upstream.profileMissing = false
  f.upstream.accessible = false
  await assert.rejects(f.request(admin), check("storage"))
  f.upstream.accessible = true
  const route = standalone.direct!
  f.api.config.direct = { ...route, movie: { ...route.movie, folder: "/wrong" } }
  await assert.rejects(f.request(admin), check("storage"))
  f.upstream.titles.set("/3/tv/1", {
    id: 1,
    name: "No match",
    seasons: [{ season_number: 1, episode_count: 4 }],
  })
  await assert.rejects(f.request(admin, show), check("unmatched"))
  assert.equal((await f.state(admin)).me.reserved, 0)
})
test("a conflicting catalog ID or missing Sonarr season cannot result in a direct external write", async (t) => {
  for (const change of [
    { tmdbId: 45 },
    { seasons: [{ seasonNumber: 2 }] },
    { seasons: [{ seasonNumber: 1 }, { seasonNumber: 1 }] },
  ]) {
    const f = new Harness(t, standalone)
    const admin = await f.login()
    const series = await f.request(admin, show)
    f.upstream.lookupOverride = [{ tvdbId: 201, tmdbId: 1, seasons: [{ seasonNumber: 1 }], ...change }]
    await assert.rejects(f.decide(admin, series.id, "approve"), check(409))
    assert.equal((await f.state(admin)).entries[0].status, "pending")
    assert.equal(f.upstream.sends.length, 0)
    assert.equal((await f.state(admin)).me.reserved, show.estimate)
  }
})
