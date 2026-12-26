import assert from "node:assert/strict"
import test from "node:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Api } from "../src/server/api"
import { Harness, film, result, show, check } from "./fixture"
import { standalone, series, alice } from "./upstream"

const day = 86_400_000

test("expired TMDB data disappears from saved titles and requests even offline, without releasing storage", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1) })
  const f = new Harness(t, standalone)
  const admin = await f.login()
  const saved = result(await f.call("save", { id: film.id, saved: true }, admin)).state.saved[0]
  const request = await f.request(admin)
  assert.equal(saved.title, "First Light")
  assert.equal(request.media.poster, "https://image.tmdb.org/t/p/w500/example.jpg")
  f.upstream.titles.set("/3/movie/1", { id: 1, adult: true })
  t.mock.timers.tick(181 * day)
  const next = await f.login()
  const state = await f.sync(next)
  assert.equal(state.me.reserved, film.estimate)
  assert.equal(state.entries[0].id, request.id)
  assert.equal(state.entries[0].ownerId, state.me.id)
  assert.equal(state.entries[0].status, "pending")
  for (const title of [state.saved[0], state.entries[0].media]) {
    assert.equal(title.id, film.id)
    assert.notEqual(title.title, "First Light")
    assert.equal(title.synopsis, "")
    assert.equal(title.year, 0)
    assert.deepEqual(title.genres, [])
    for (const key of ["poster", "backdrop", "runtime", "rating"] as const)
      assert.equal(title[key], undefined)
  }
  await f.decide(next, request.id, "cancel")
  assert.equal((await f.state(next)).me.reserved, 0)
})

test("a successful Overseerr refresh repopulates a saved show and the two independent season requests", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1) })
  const f = new Harness(t)
  const { admin, member } = await f.users()
  await f.call("save", { id: show.id, saved: true }, member)
  const one = await f.request(member, show)
  const two = await f.request(admin, { ...show, seasons: [2], estimate: 5_300_000_000 })
  t.mock.timers.tick(65 * day)
  f.upstream.titles.set("tv/1", { ...series(1), name: "Updated show", posterPath: "/new.png" })
  const owner = await f.login()
  const both = await f.sync(owner)
  for (const claim of [one, two]) {
    const after = both.entries.find((r) => r.id === claim.id)!
    assert.equal(after.media.title, "Updated show")
    assert.equal(after.ownerId, claim.ownerId)
    assert.deepEqual(after.seasons, claim.seasons)
    assert.equal(after.updated, claim.updated)
  }
  const user = await f.login(alice)
  const state = await f.state(user)
  assert.equal(state.saved[0].poster, "https://image.tmdb.org/t/p/w500/new.png")
  assert.equal(state.me.reserved, one.estimate)
  assert.equal(both.me.reserved, two.estimate)
  await assert.rejects(f.request(user, show), check("duplicate"))
  assert.equal(f.upstream.sends.length, 0)
})

const local = {
  inventoryUrl: "http://inventory.invalid",
  autoStorage: true,
}
const first = {
  key: 112,
  tmdbId: 1,
  title: "My library copy",
  kind: "movie",
  added: 1697000000000,
  year: 2024,
  synopsis: "Local description",
  bytes: 12_000_000_000,
  files: 1,
  seasons: [],
}
const volume = {
  version: 1,
  total: 500_000_000_000,
  free: 110_000_000_000,
  allocated: 24_000_000_000,
  missing: 0,
  files: 2,
  items: [first, { ...first, key: 113, tmdbId: 2, title: "Second copy" }],
}

test("a library scan, save and later removal do not extend the lifetime of a fallback poster", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1) })
  const f = new Harness(t, local)
  f.upstream.snapshot = volume
  const admin = await f.login()
  const saved = result(await f.call("save", { id: film.id, saved: true }, admin)).state.saved[0]
  assert.match(saved.poster!, /example.jpg/)
  t.mock.timers.tick(50 * day)
  const again = await f.login()
  assert.equal(result(await f.call("library", {}, again)).library[0].media.poster, saved.poster)
  f.upstream.snapshot = { ...volume, files: 1, items: volume.items.slice(1), allocated: first.bytes }
  await f.sync(again)
  t.mock.timers.tick(45_000)
  await f.sync(again)
  const past = result(await f.call("archive", {}, again)).archive[0]
  assert.equal(past.media.poster, saved.poster)
  f.upstream.titles.set("movie/1", { id: 1, adult: true })
  f.upstream.titles.set("movie/2", { id: 2, adult: true })
  t.mock.timers.tick(11 * day)
  const user = await f.login()
  const state = await f.sync(user)
  const after = result(await f.call("archive", {}, user)).archive[0]
  assert.equal(after.id, past.id)
  assert.equal(after.bytes, first.bytes)
  assert.equal(after.media.poster, undefined)
  assert.equal(after.media.title, first.title)
  assert.equal(state.saved[0].title, first.title)
  assert.equal(state.saved[0].poster, undefined)
  assert.equal(result(await f.call("library", {}, user)).library[0].media.poster, undefined)
  assert.equal(result(await f.call("review", {}, user)).review.units[0].media.poster, undefined)
  f.upstream.titles.set("movie/1", { id: 1, title: "Catalog label", posterPath: "/replacement.png" })
  const refreshed = await f.sync(user)
  const restored = result(await f.call("archive", {}, user)).archive[0]
  for (const media of [refreshed.saved[0], restored.media]) {
    assert.equal(media.title, first.title)
    assert.equal(media.poster, "https://image.tmdb.org/t/p/w500/replacement.png")
  }
  assert.equal(restored.removed, past.removed)
})

test("a portable backup excludes reusable catalog content while retaining requests, saved choices and claims", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "reelspace-redacted-"))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const f = new Harness(t, { db: join(dir, "source.sqlite") })
  const { member } = await f.users()
  const entry = await f.request(member, show)
  await f.call("save", { id: film.id, saved: true }, member)
  const path = execFileSync(process.execPath, ["scripts/backup.mjs"], {
    encoding: "utf8",
    env: { ...process.env, DATABASE_PATH: f.api.config.db },
  }).trim()
  const bytes = readFileSync(path)
  for (const value of [
    "First Light",
    "North Star",
    "A synthetic title for integration testing.",
    "example.jpg",
    "hero.jpg",
    "image.tmdb.org",
  ])
    assert(!bytes.includes(Buffer.from(value)), "Backup contains " + value)
  const restored = new Harness(t, { db: path })
  restored.upstream.titles.set("movie/1", { id: 1, adult: true })
  restored.upstream.titles.set("tv/1", { id: 1, adult: true })
  const owner = await restored.login()
  await restored.sync(owner)
  const viewer = await restored.login(alice)
  const state = await restored.state(viewer)
  assert.equal(state.me.reserved, show.estimate)
  assert.equal(state.entries[0].id, entry.id)
  assert.deepEqual(state.entries[0].seasons, [1])
  assert.equal(state.saved[0].id, film.id)
  assert.equal(state.saved[0].poster, undefined)
  assert.equal((await f.state(member)).saved[0].title, "First Light")
  restored.upstream.titles.clear()
  await restored.sync(owner)
  assert.equal((await restored.state(viewer)).saved[0].title, "First Light")
})

test("upgrading an undated library keeps local titles, claims and the manager link during a catalog outage", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "reelspace-upgrade-"))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const config = { ...local, db: join(dir, "existing.sqlite") }
  const legacy = new Harness(t, config)
  legacy.upstream.snapshot = volume
  const owner = await legacy.login()
  await legacy.call("save", { id: film.id, saved: true }, owner)
  const entry = await legacy.request(owner, show)
  // Plex independently identified this series when season two arrived.
  const localShow = {
    ...first,
    key: 114,
    kind: "tv",
    tvdbId: 201,
    title: "Library show",
    files: 3,
    seasons: [{ number: 2, bytes: first.bytes, episodes: 3, files: 3 }],
  }
  legacy.upstream.snapshot = {
    ...volume,
    files: 5,
    allocated: volume.allocated + first.bytes,
    items: [...volume.items, localShow],
  }
  await legacy.sync(owner)
  // Prior to the upgrade the database had no origin or time tags on titles.
  const db = legacy.api.store.db
  db.exec(`UPDATE saved SET data=json_remove(data,'$.artworkFetchedAt','$.localMetadata');
    UPDATE inventory SET data=json_remove(data,'$.media.artworkFetchedAt');
    UPDATE requests SET data=json_remove(data,'$.media.catalogFetchedAt')`)
  const upgraded = new Harness(t, config)
  upgraded.upstream.snapshot = legacy.upstream.snapshot
  upgraded.upstream.titles.set("tv/1", { id: 1, adult: true })
  upgraded.upstream.titles.set("movie/1", { id: 1, adult: true })
  const state = await upgraded.state(owner)
  const request = state.entries.find((e) => e.id === entry.id)!
  assert.equal(state.saved[0].title, first.title)
  assert.equal(state.saved[0].poster, undefined)
  assert.equal(request.media.tvdbId, entry.media.tvdbId)
  assert.equal(request.media.title, localShow.title)
  assert.equal(request.media.backdrop, undefined)
  assert.equal(state.me.reserved, show.estimate)
  assert.equal(state.seasonAvailability[show.id][1], "requested")
})

test("an idle on-disk server expires the last response without a new login, including the SQLite log", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "reelspace-idle-"))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: Date.UTC(2026, 0, 1) })
  const db = join(dir, "library.sqlite")
  const f = new Harness(t, { db })
  const owner = await f.login()
  await f.call("save", { id: film.id, saved: true }, owner)
  const read = () =>
    JSON.parse(String(f.api.store.one("SELECT data FROM saved WHERE media=?", film.id)?.data))
  assert.equal(read().poster, "https://image.tmdb.org/t/p/w500/example.jpg")
  t.mock.timers.tick(59 * day)
  assert.equal(read().title, "First Light")
  t.mock.timers.tick(2 * day)
  assert.equal(read().poster, undefined)
  assert.equal(read().id, film.id)
  for (const suffix of ["", "-wal"]) {
    assert(
      !readFileSync(db + suffix).includes(Buffer.from("example.jpg")),
      "Expired poster persisted in " + (suffix || "database"),
    )
  }
})

test("a backup that cannot scrub a malformed record leaves no unfiltered database in the output folder", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "reelspace-failed-"))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const db = join(dir, "original.sqlite")
  const f = new Harness(t, { db })
  const owner = await f.login()
  await f.call("save", { id: film.id, saved: true }, owner)
  f.api.store.run("UPDATE saved SET data='broken' WHERE media=?", film.id)
  const out = join(dir, "exports")
  assert.throws(() =>
    execFileSync(process.execPath, ["scripts/backup.mjs", out], {
      stdio: "pipe",
      env: { ...process.env, DATABASE_PATH: db },
    }),
  )
  assert.deepEqual(readdirSync(out, { recursive: true }), [])
  assert.equal(f.api.store.one("SELECT count(*) AS n FROM sessions")?.n, 1)
})

test("a portable backup of an older installation also works before the inventory tables exist", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "reelspace-old-snapshot-"))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const db = join(dir, "legacy.sqlite")
  const f = new Harness(t, { db })
  const owner = await f.login()
  const request = await f.request(owner)
  f.api.store.db.exec(
    "DROP TABLE holdings; DROP TABLE removed_media; DROP TABLE inventory; UPDATE requests SET data=json_remove(data,'$.media.catalogFetchedAt')",
  )
  const path = execFileSync(process.execPath, ["scripts/backup.mjs"], {
    encoding: "utf8",
    env: { ...process.env, DATABASE_PATH: db },
  }).trim()
  assert(!readFileSync(path).includes(Buffer.from("example.jpg")))
  const copy = new Harness(t, { db: path })
  const entry = copy.api.store.entry("live", request.id)
  assert.equal(entry.ownerId, request.ownerId)
  assert.equal(entry.estimate, film.estimate)
  assert.equal(entry.media.id, film.id)
  assert.equal(entry.media.poster, undefined)
})

test("a stalled poster refresh cannot hold a sync open until the normal service timeout", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "reelspace-catalog-timeout-"))
  t.after(() => rmSync(dir, { force: true, recursive: true }))
  const db = join(dir, "original.sqlite")
  const f = new Harness(t, { db })
  const token = await f.login()
  await f.call("save", { id: film.id, saved: true }, token)
  f.api.store.run("UPDATE saved SET data=json_remove(data,'$.catalogFetchedAt')")
  let cancelled = false
  const api = new Api(f.api.config, async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input.toString()).pathname
    if (!path.endsWith("/movie/1")) return f.upstream.handle(input, init)
    await new Promise<void>((finish) => {
      const fallback = setTimeout(finish, 4000)
      init?.signal?.addEventListener(
        "abort",
        () => {
          clearTimeout(fallback)
          cancelled = true
          finish()
        },
        { once: true },
      )
    })
    throw Error("Catalog unavailable")
  })
  t.after(() => api.store.db.close())
  const state = result(
    await api.handle("sync", {}, { channel: "web", device: "test-web-browser-1234", token, ip: "127.0.0.1" }),
  ).state
  assert(cancelled, "The budget elapsed without aborting the slow catalog request")
  assert.equal(state.saved[0].poster, undefined)
  assert.equal(state.saved[0].id, film.id)
  assert.equal(f.upstream.sends.length, 0)
})
