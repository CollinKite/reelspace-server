// Launch a production build with fixed in-memory upstream responses.
// This file is outside src/ and excluded from Docker, standalone and release builds.
import { createHash } from "node:crypto"
import { createServer } from "node:http"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Store } from "../../src/server/store"
import { Upstream, alice, bob, defaults, owner, standaloneEnvironment } from "../upstream"

import { loadCollection } from "./collection"

async function run() {
  const mock = new Upstream()
  const inventory = process.env.INVENTORY_FIXTURE === "1"
  const standalone = process.env.DIRECT_FIXTURE === "1"
  const temp =
    inventory && process.env.RECOVERY_FIXTURE === "1"
      ? mkdtempSync(join(tmpdir(), "reelspace-restore-tests-"))
      : undefined
  const database = temp ? join(temp, "fixture.sqlite") : ":memory:"
  const hostname = "127.0.0.1",
    port = inventory ? Number(process.env.INVENTORY_PORT || 3425) : standalone ? 3423 : 3421,
    origin = "http://" + hostname + ":" + port
  Object.assign(process.env, {
    REELSPACE_MODE: "live",
    APP_ORIGIN: origin,
    DATABASE_PATH: database,
    NEXT_TELEMETRY_DISABLED: "1",
    ENABLE_REQUESTS: "true",
    PLEX_OWNER_ID: "100",
    SERVER_NAME: "Local QA",
    OWNER_GB: "60",
    STORAGE_GB: "160",
    RESERVE_GB: "10",
    REQUEST_PROVIDER: "overseerr",
    PROFILE_RATES: JSON.stringify(temp ? { ...defaults.rates, "movie-4": 36 } : defaults.rates),
    PLEX_SERVER_ID: "fakeplex",
    OVERSEERR_URL: defaults.overseerr!.url,
    OVERSEERR_KEY: defaults.overseerr!.key,
    RADARR_URL: defaults.radarr!.url,
    RADARR_KEY: defaults.radarr!.key,
    SONARR_URL: defaults.sonarr!.url,
    SONARR_KEY: defaults.sonarr!.key,
    ...(standalone ? standaloneEnvironment : {}),
    ...(inventory
      ? {
          PLEX_INVENTORY_URL: "http://inventory.invalid",
          AUTO_STORAGE: "true",
          OWNER_GB: "40",
          RESERVE_GB: "25",
        }
      : {}),
  })
  const device = (role: string) =>
    "reelspace-" +
    createHash("sha256")
      .update(origin + ":reelspace-test-device-" + role)
      .digest("hex")
      .slice(0, 32)
  if (inventory) loadCollection(mock, process.env.SEASON_FIXTURE === "1")
  if (temp) {
    const seed = new Store({
      ...defaults,
      db: database,
      autoStorage: true,
      ownerQuota: 40e9,
      inventoryUrl: "http://inventory.invalid",
    })
    const past = {
      id: "past-movie-1",
      media: {
        title: "First Light",
        kind: "movie",
        synopsis: "Fictional title",
        id: "movie-1",
        year: 2024,
        genres: [],
      },
      legacy: true,
      added: 0,
      removed: Date.now() - 1000 * 86400 * 120,
      bytes: 57e9,
      files: 1,
    }
    seed.run("INSERT INTO removed_media VALUES(?,?,?,?)", past.id, "live", past.removed, JSON.stringify(past))
    seed.db.close()
    mock.movieRows.push({
      id: 31,
      tmdbId: 1,
      qualityProfileId: 4,
      hasFile: false,
      monitored: false,
      sizeOnDisk: 0,
      rootFolderPath: "/radarr",
    })
    process.on("exit", () => rmSync(temp, { recursive: true, force: true }))
  }
  mock.autoImport = true
  mock.chooseAccount = (client) =>
    client === device("admin")
      ? owner
      : client === device("user")
        ? alice
        : client === device("bob")
          ? bob
          : client === device("swift")
            ? { id: 115, username: "Swift Test", email: "swift@example.test", confirmed: true }
            : { id: 106, username: "Unknown account", email: "unknown@example.test", confirmed: true }
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (
      [
        "plex.tv",
        standalone ? "api.themoviedb.org" : "overseerr.invalid",
        "radarr.invalid",
        "inventory.invalid",
        "sonarr.invalid",
      ].includes(url.hostname)
    ) {
      return mock.handle(input, options)
    }
    if (url.hostname !== hostname && url.hostname !== "localhost") throw Error("Tests must run locally")
    return originalFetch(input, options)
  }
  const next = (await import("next")).default
  const server = next({ dev: false, hostname, port })
  await server.prepare()
  const handle = server.getRequestHandler()
  const http = createServer((req, res) => {
    void handle(req, res)
  })
  http.listen(port, hostname, () => console.log("Isolated services ready on loopback."))
  process.on("SIGTERM", () => {
    http.close()
    void server.close().finally(() => process.exit())
  })
}
run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
