import assert from "node:assert/strict"
import test from "node:test"
import { readConfig } from "../src/server/config"
import { GB } from "../src/lib/model"
import { standaloneEnvironment, standalone } from "./upstream"

const connected = {
  REELSPACE_MODE: "live",
  PLEX_OWNER_ID: "21",
  APP_ORIGIN: "https://screening.example.test/",
  RADARR_URL: "http://radarr:7878",
  RADARR_KEY: "test",
  SONARR_URL: "http://sonarr:8989",
  SONARR_KEY: "test",
  OVERSEERR_URL: "http://overseerr:5055",
  OVERSEERR_KEY: "test",
  OWNER_GB: "25",
  STORAGE_GB: "40",
  PROFILE_RATES: '{"movie-2":3.6,"tv-8":1.9}',
}

test("live mode requires explicit connection settings, exact origin and positive account ID", () => {
  assert(!readConfig({}).live)
  for (const overrides of [
    { REELSPACE_MODE: "demo" },
    { REELSPACE_MODE: undefined },
    { SONARR_KEY: "" },
    { OVERSEERR_URL: "" },
    { RADARR_KEY: "" },
    { PLEX_OWNER_ID: "0" },
    { PLEX_OWNER_ID: "1.2" },
    { PLEX_OWNER_ID: "001" },
    { PLEX_OWNER_ID: "100000000000000000000" },
    { APP_ORIGIN: "https://a.example.test/a" },
    { APP_ORIGIN: "http://example.test" },
    { APP_ORIGIN: "https://alice:pw@example.test" },
    { APP_ORIGIN: "https://example.test?login" },
    { RADARR_URL: "http://admin:pass@example.test" },
    { SONARR_URL: "file:///data" },
    { OVERSEERR_URL: "https://example.test?query" },
  ])
    assert.throws(() => readConfig({ ...connected, ...overrides }))
  const config = readConfig(connected)
  assert(config.live)
  assert(!config.writes)
  assert.equal(config.origin, "https://screening.example.test")
  assert.equal(config.pool, 40 * GB)
  assert.equal(config.rates["movie-2"], 3.6)
  assert(readConfig({ ...connected, ENABLE_REQUESTS: "true" }).writes)
  assert(!readConfig({ ...connected, ENABLE_REQUESTS: "1" }).writes)
})

test("invalid estimates, units and provider settings stop startup", () => {
  for (const overrides of [
    { STORAGE_GB: "20.5" },
    { STORAGE_GB: "-1" },
    { OWNER_GB: "41" },
    { OWNER_GB: "0" },
    { RESERVE_GB: "-5" },
    { REQUEST_PROVIDER: "other" },
    ...["{", "[]", "null", '{"movie-0":2}', '{"tv-7":-5}', '{"tv-4":"1"}', '{"tv-4":900}', '{"any-5":2}'].map(
      (PROFILE_RATES) => ({ PROFILE_RATES }),
    ),
  ])
    assert.throws(() => readConfig({ ...connected, ...overrides }))
})

test("direct discovery requires an explicit catalog token and both profile and folder pairs", () => {
  const settings = { ...connected, ...standaloneEnvironment }
  assert.deepEqual(readConfig(settings).direct, standalone.direct)
  assert(!readConfig(settings).overseerr)
  assert.equal(readConfig({ ...connected, REQUEST_PROVIDER: "arr" }).direct, undefined)
  assert.throws(() => readConfig({ TMDB_READ_TOKEN: "example" }))
  for (const overrides of [
    { REQUEST_PROVIDER: "overseerr" },
    { OVERSEERR_URL: "http://overseerr" },
    { OVERSEERR_KEY: "broken" },
    { TMDB_READ_TOKEN: "" },
    { TMDB_READ_TOKEN: "Bearer secret" },
    { RADARR_PROFILE_ID: "0" },
    { SONARR_PROFILE_ID: undefined },
    { SONARR_PROFILE_ID: "7.5" },
    { SONARR_PROFILE_ID: "01" },
    { RADARR_ROOT_FOLDER: " " },
    { SONARR_ROOT_FOLDER: "/shows/../files" },
    { RADARR_ROOT_FOLDER: undefined },
    { SONARR_KEY: "" },
  ])
    assert.throws(() => readConfig({ ...settings, ...overrides }))
})
