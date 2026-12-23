import { readConfig } from "../src/server/config"
import { MediaServices } from "../src/server/media"
import { PlexSignIn } from "../src/server/plex"
import { Store } from "../src/server/store"
import { Problem } from "../src/server/errors"
import { Library } from "../src/server/policy"
import { estimate } from "../src/lib/model"
import { randomUUID } from "node:crypto"
import assert from "node:assert/strict"

async function main() {
  const config = { ...readConfig(), db: ":memory:", writes: false }
  const probe = process.argv.includes("--client-cases")
  const log = probe ? (...values: unknown[]) => console.error(...values) : console.log
  if (probe && process.argv.includes("--pin")) throw Error("Client verification only allows reads")
  assert(config.live, "Set live service endpoints for this read-only check")
  const onlyRead: typeof fetch = (input, init) => {
    const url = String(input)
    const method = init?.method || (input instanceof Request ? input.method : "GET")
    assert(
      method === "GET" ||
        (process.argv.includes("--pin") &&
          url === "https://plex.tv/api/v2/pins?strong=true" &&
          method === "POST"),
    )
    return fetch(input, init)
  }
  const media = new MediaServices(config, onlyRead)
  for (const kind of ["movie", "tv"] as const) {
    const r = await media.routing(kind)
    log(
      kind,
      r.profiles.length,
      "matching quality profiles, default ID",
      r.profiles.find((p) => p.preferred)?.id,
      "media folder reachable",
    )
  }
  if (!config.direct) {
    const people = await media.directory()
    assert(people.some((p) => p.plexId === config.owner))
    log("Directory available. Configured Plex owner present.")
  }
  const catalog = await media.discover()
  log("Discover:", catalog.movies.length, "movies,", catalog.shows.length, "series")
  assert(catalog.movies.length && catalog.shows.length)
  for (const id of ["movie-693134", "tv-1399"]) {
    const item = await media.detail(id)
    assert.equal(item.id, id)
    if (item.kind === "tv") assert(item.seasons?.length && item.tvdbId)
    await media.inspect(item, item.kind === "tv" ? [1] : [])
    log("Verified", item.kind, "details, provider ID and file lookup")
  }
  const matches = await media.search("Interstellar")
  assert(matches.length > 0)
  log("Search returned", matches.length, "matches")
  if (process.argv.includes("--reserve") || probe) {
    // The synthetic user, approvals and claims live only in this process. Reject all supplier writes above.
    const store = new Store(config)
    const library = new Library(store, media)
    try {
      const a = { room: "live", id: randomUUID() }
      store.putMember(a.room, {
        id: a.id,
        plexId: "preflight",
        name: "Temporary tester",
        access: "active",
        role: "admin",
        owner: true,
        quota: config.ownerQuota,
        used: 0,
        reserved: 0,
        tvProfile: 0,
        movieProfile: 0,
        revision: 1,
      })
      await library.refresh(a, true)
      const before = store.state(a)
      assert(!before.server?.error && !before.server?.writes)
      const cases: object[] = []
      for (const list of [catalog.movies, catalog.shows]) {
        let checked = false
        for (const initial of list.filter((t) => !t.external).slice(0, 10)) {
          const item = await media.detail(initial.id)
          const season = item.seasons?.find((s) => !s.external)
          if (item.external || (item.kind === "tv" && (!item.tvdbId || !season))) continue
          const seasons = season ? [season.number] : []
          const candidates = before.profiles
            .filter((p) => p.kind === item.kind && (!item.seriesProfile || item.seriesProfile === p.id))
            .map((profile) => ({ profile, bytes: estimate(item, profile, seasons) }))
            .filter((c) => c.bytes > 0 && c.bytes <= before.me.quota)
            .sort((a, b) => a.bytes - b.bytes)
          if (!candidates.length) continue
          const { profile, bytes } = candidates[0]
          try {
            const request = await library.request(a, item.id, seasons, profile.id, bytes)
            const pending = store.state(a)
            assert.equal(pending.me.reserved, bytes)
            await assert.rejects(
              library.request(a, item.id, seasons, profile.id, bytes),
              (e) => e instanceof Problem && e.code === "duplicate",
            )
            await assert.rejects(
              library.decide(a, request.id, "approve"),
              (e) => e instanceof Problem && e.code === "disabled",
            )
            await library.decide(a, request.id, "cancel")
            assert.equal(store.state(a).me.reserved, 0)
            assert.equal(store.one("SELECT count(*) AS n FROM claims")?.n, 0)
            if (probe)
              cases.push({
                item,
                profileId: profile.id,
                seasons,
                bytes,
                requestId: request.id,
                pending,
                after: store.state(a),
              })
            log(
              "Checked",
              item.kind,
              "reservation, duplicate protection, approval lock and refund in memory.",
            )
            checked = true
            break
          } catch (e) {
            if (!(e instanceof Problem && e.code === "duplicate")) throw e
          }
        }
        if (!checked)
          throw new Problem(
            "No eligible " + list[0].kind + " in the first ten results for the configured owner quota.",
          )
      }
      if (probe) {
        // The only records here belong to the synthetic in-memory tester. Exclude
        // machine links and host details from this pipe as well.
        const sample = JSON.stringify({ before, cases }, (key, value) => {
          if (key === "serverName") return "Test cinema"
          if (["plexUrl", "volumes"].includes(key)) return undefined
          return value
        })
        for (const secret of [
          config.overseerr?.key,
          config.radarr?.key,
          config.sonarr?.key,
          config.direct?.readToken,
          config.plexServerId,
          config.origin,
        ]) {
          if (secret && secret.length >= 12 && sample.includes(secret)) throw Error("Unsafe client fixture")
        }
        process.stdout.write(sample)
      }
    } finally {
      store.db.close()
    }
  }
  if (process.argv.includes("--pin")) {
    const store = new Store(config)
    const plex = new PlexSignIn(store, onlyRead)
    const browser = randomUUID()
    const pending = await plex.start("web", browser)
    assert(pending.url.startsWith("https://app.plex.tv/auth#?"))
    assert.equal(await plex.finish(pending.challenge, "web", undefined, browser), null)
    console.log("Plex issued a new sign-in challenge. Pending login confirmed.")
    store.db.close()
  }
}
main().catch((e) => {
  console.error(
    e instanceof Problem ? e.message : "Verification failed: " + (e instanceof Error ? e.name : "unknown"),
  )
  process.exitCode = 1
})
