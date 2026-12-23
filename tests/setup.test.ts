import test from "node:test"
import assert from "node:assert/strict"
import { checkSetup, ownerId, setupConfig } from "../scripts/setup-lib"
import { Upstream, defaults, standalone } from "./upstream"

test("owner lookup uses a short lived Plex challenge without a redirect or a real database", async () => {
  const api = new Upstream()
  let url = ""
  api.waiting = true
  let polls = 0
  const id = await ownerId(
    (link) => {
      url = link
    },
    api.handle,
    async () => {
      api.waiting = ++polls < 2
    },
  )
  assert.equal(id, defaults.owner)
  assert.equal(polls, 2)
  assert.equal(new URL(url).origin, "https://app.plex.tv")
  assert.doesNotMatch(url, /forwardUrl|synthetic-plex|example\.test/)
  assert.ok(api.incoming.every((call) => call.host === "plex.tv"))
  api.account.restricted = true
  await assert.rejects(
    ownerId(
      () => {},
      api.handle,
      async () => {},
    ),
    /unrestricted/,
  )
})

test("setup checks both routing modes using reads only without printing server data", async () => {
  for (const config of [defaults, { ...defaults, ...standalone }]) {
    const api = new Upstream()
    const lines: string[] = []
    await checkSetup(config, (line) => lines.push(line), api.handle)
    assert.ok(api.incoming.every((call) => call.method === "GET"))
    assert.equal(api.incoming.filter((c) => c.path === "queue").length, 2)
    assert.equal(api.sends.length, 0)
    assert.match(lines.join(" "), /Radarr.*Sonarr.*Movie discovery/)
    assert.doesNotMatch(lines.join(" "), /\.invalid|example\.test|radarr-test|fixture|\/sonarr/)
    api.disconnected = true
    await assert.rejects(
      checkSetup(config, () => {}, api.handle),
      /^Error: Check Radarr/,
    )
  }
})

test("setup rejects incomplete and mixed configurations with safe feedback", () => {
  assert.throws(() => setupConfig({}), /live Compose/)
  const env = { REELSPACE_MODE: "live", APP_ORIGIN: "https://home.test", PLEX_OWNER_ID: "123" }
  assert.throws(() => setupConfig({ ...env, PLEX_OWNER_ID: "" }), /numeric Plex/)
  assert.throws(
    () => setupConfig({ ...env, REQUEST_PROVIDER: "arr", OVERSEERR_KEY: "test" }),
    /both OVERSEERR/,
  )
  assert.throws(() => setupConfig({ ...env, ENABLE_REQUESTS: "yes" }), /true or false/)
  assert.throws(() => setupConfig({ ...env, APP_ORIGIN: "bad input" }), /format/)
})
