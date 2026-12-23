import { setTimeout as delay } from "node:timers/promises"
import { readConfig, type Config } from "../src/server/config"
import { MediaServices } from "../src/server/media"
import { PlexSignIn } from "../src/server/plex"
import { Store } from "../src/server/store"

// This console helper never opens the server's database or modifies its owner.
export async function ownerId(
  show: (url: string) => void,
  request: typeof fetch = fetch,
  wait: () => Promise<void> = () => delay(2500),
) {
  const store = new Store({ ...readConfig({}), live: true, db: ":memory:" })
  try {
    const signIn = new PlexSignIn(store, request)
    const pin = await signIn.start("native")
    // There is no listening web service during this one-off CLI flow.
    const url = new URL(pin.url)
    const params = new URLSearchParams(url.hash.slice(2))
    params.delete("forwardUrl")
    url.hash = "?" + params.toString()
    show(url.href)
    while (Date.now() < pin.expires) {
      await wait()
      const session = await signIn.finish(pin.challenge, "native")
      if (session) {
        const id = store.actor(session.actor, false, true).plexId
        if (!id || !/^[1-9]\d*$/.test(id)) throw Error("Missing account ID")
        return id
      }
    }
    throw Error("Sign-in expired")
  } finally {
    store.db.close()
  }
}

export function setupConfig(env: Record<string, string | undefined>) {
  if (env.REELSPACE_MODE !== "live") throw Error("Use the live Compose file with a private .env file.")
  if (!env.APP_ORIGIN || /^https?:\/\/(?:[\w-]+\.)*example\.(?:com|net|org)(?:[/:]|$)/i.test(env.APP_ORIGIN))
    throw Error("Set APP_ORIGIN to your private HTTPS address.")
  if (!env.PLEX_OWNER_ID) throw Error("Set PLEX_OWNER_ID to your numeric Plex account ID.")
  if (env.REQUEST_PROVIDER === "arr" && Boolean(env.OVERSEERR_URL) !== Boolean(env.OVERSEERR_KEY))
    throw Error("Clear both OVERSEERR values to use the direct Radarr and Sonarr setup.")
  if (env.ENABLE_REQUESTS && !["true", "false"].includes(env.ENABLE_REQUESTS))
    throw Error("Set ENABLE_REQUESTS to true or false.")
  try {
    return { ...readConfig(env), writes: false, db: ":memory:" }
  } catch (error) {
    if (error instanceof TypeError) throw Error("Check the format of APP_ORIGIN and the service URLs.")
    throw error
  }
}

// The check has no path to a media write, even on an enabled deployment.
export async function checkSetup(
  config: Config,
  log: (message: string) => void,
  request: typeof fetch = fetch,
) {
  const services = new MediaServices({ ...config, writes: false }, async (input, init) => {
    if ((init?.method || (input instanceof Request ? input.method : "GET")) !== "GET")
      throw Error("Read only")
    return request(input, init)
  })
  for (const kind of ["movie", "tv"] as const) {
    const service = kind === "movie" ? "Radarr" : "Sonarr"
    try {
      const route = await services.routing(kind)
      await services.queue(kind, true)
      log(
        service +
          " folder, free space, queue and profiles verified. Default profile ID " +
          route.profiles.find((p) => p.preferred)!.id +
          ".",
      )
    } catch {
      throw Error(
        "Check " +
          service +
          " connectivity, API key, default profile, queue and root folder" +
          (config.direct ? "." : ", including the default server in Overseerr."),
      )
    }
  }
  if (!config.direct) {
    const people = await services.directory().catch(() => {
      throw Error("Check the Overseerr API key and user directory.")
    })
    if (!people.some((person) => person.plexId === config.owner))
      throw Error(
        "The configured Plex owner is missing from Overseerr. Check the Plex account ID and user sync.",
      )
    log("Plex owner found in Overseerr.")
  }
  try {
    const catalog = await services.discover()
    if (!catalog.movies.length) throw Error()
    log("Movie discovery verified.")
    if (!catalog.shows.length) log("No US streaming results. Check the catalog provider.")
  } catch {
    throw Error(
      config.direct ? "Check the TMDB read token and network connection." : "Check discovery in Overseerr.",
    )
  }
}
