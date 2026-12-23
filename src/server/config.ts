import path from "node:path"
import { GB } from "../lib/model"
export interface Endpoint {
  url: string
  key: string
}
interface DefaultRoute {
  profileId: number
  folder: string
}
export interface Config {
  live: boolean
  db: string
  name: string
  origin: string
  owner: string
  writes: boolean
  pool: number
  ownerQuota: number
  safetyGB: number
  overseerr?: Endpoint
  direct?: { readToken: string; movie: DefaultRoute; tv: DefaultRoute }
  radarr?: Endpoint
  sonarr?: Endpoint
  plexServerId?: string
  inventoryUrl?: string
  autoStorage?: boolean
  provider: "overseerr" | "arr"
  rates: Record<string, number>
}
type Env = Record<string, string | undefined>
function readRoute(env: Env, key: "RADARR" | "SONARR"): DefaultRoute {
  const id = env[key + "_PROFILE_ID"] ?? ""
  const folder = env[key + "_ROOT_FOLDER"] ?? ""
  if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)))
    throw Error("Set a positive integer for " + key + "_PROFILE_ID")
  if (!folder.trim() || /[\r\n]/.test(folder) || folder.split(/[/\\]/).includes(".."))
    throw Error("Set " + key + "_ROOT_FOLDER to the exact path reported by the service")
  return { profileId: Number(id), folder }
}
function readEndpoint(env: Env, key: string) {
  const url = env[key + "_URL"]?.replace(/\/+$/, "")
  const secret = env[key + "_KEY"]
  if (!url && !secret) return
  if (!url || !secret) throw Error(key + " needs both URL and key")
  const u = new URL(url)
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash)
    throw Error("Invalid service URL")
  return { url, key: secret }
}
export function readConfig(env: Env = process.env): Config {
  const connected = Boolean(
    env.OVERSEERR_URL ||
    env.RADARR_URL ||
    env.SONARR_URL ||
    env.PLEX_OWNER_ID ||
    env.PLEX_INVENTORY_URL ||
    env.OVERSEERR_KEY ||
    env.TMDB_READ_TOKEN ||
    env.RADARR_KEY ||
    env.SONARR_KEY,
  )
  if (
    (connected && env.REELSPACE_MODE !== "live") ||
    !["demo", "live", undefined].includes(env.REELSPACE_MODE)
  )
    throw Error("Set REELSPACE_MODE to live for connected services")
  const live = env.REELSPACE_MODE === "live"
  const origin = env.APP_ORIGIN?.replace(/\/+$/, "") || ""
  const owner = env.PLEX_OWNER_ID || ""
  const pool = Number(env.STORAGE_GB || 2000)
  const ownerGB = Number(env.OWNER_GB || Math.min(250, Math.max(1, Math.floor(pool / 2))))
  if (!Number.isSafeInteger(ownerGB) || ownerGB < 1 || ownerGB > pool)
    throw Error("Invalid initial owner allocation")
  const safetyGB = Number(env.RESERVE_GB || 50)
  if (
    live &&
    (!/^[1-9]\d*$/.test(owner) ||
      !Number.isSafeInteger(Number(owner)) ||
      !origin ||
      new URL(origin).origin !== origin ||
      (!origin.startsWith("https://") && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)))
  )
    throw Error("Set PLEX_OWNER_ID and a valid HTTPS APP_ORIGIN")
  if (
    !Number.isSafeInteger(pool) ||
    pool < 1 ||
    pool > 5_000_000 ||
    !Number.isSafeInteger(safetyGB) ||
    safetyGB < 0
  )
    throw Error("Invalid quota settings")
  const overseerr = live ? readEndpoint(env, "OVERSEERR") : undefined
  const radarr = live ? readEndpoint(env, "RADARR") : undefined
  const sonarr = live ? readEndpoint(env, "SONARR") : undefined
  const inventoryUrl = live ? env.PLEX_INVENTORY_URL?.replace(/\/+$/, "") : undefined
  if (inventoryUrl) {
    const u = new URL(inventoryUrl)
    if (!/^https?:$/.test(u.protocol) || u.origin !== inventoryUrl)
      throw Error("Use a dedicated HTTP origin for PLEX_INVENTORY_URL")
  }
  if (env.AUTO_STORAGE === "true" && !inventoryUrl)
    throw Error("Automatic capacity requires the Plex inventory reader")
  if (live && (!radarr || !sonarr)) throw Error("Connect Radarr and Sonarr to measure file sizes")
  if (env.REQUEST_PROVIDER && !["arr", "overseerr"].includes(env.REQUEST_PROVIDER))
    throw Error("Use overseerr or arr for REQUEST_PROVIDER")
  let direct: Config["direct"]
  if (live && !overseerr) {
    if (env.REQUEST_PROVIDER !== "arr") throw Error("Set OVERSEERR_URL and OVERSEERR_KEY")
    const readToken = env.TMDB_READ_TOKEN
    if (!readToken || /\s/.test(readToken)) throw Error("Set TMDB_READ_TOKEN for discovery without Overseerr")
    direct = { readToken, movie: readRoute(env, "RADARR"), tv: readRoute(env, "SONARR") }
  }
  let rates: unknown
  try {
    rates = JSON.parse(env.PROFILE_RATES || "{}")
  } catch {
    throw Error("PROFILE_RATES must be a JSON object")
  }
  if (
    !rates ||
    typeof rates !== "object" ||
    Array.isArray(rates) ||
    Object.entries(rates).some(
      ([key, value]) =>
        !/^(movie|tv)-[1-9]\d*$/.test(key) ||
        typeof value !== "number" ||
        !Number.isFinite(value) ||
        value <= 0 ||
        value > 500,
    )
  )
    throw Error("Set valid decimal GB/hour rates indexed by media type and quality profile ID")
  return {
    live,
    origin,
    owner,
    overseerr,
    direct,
    radarr,
    sonarr,
    plexServerId: env.PLEX_SERVER_ID,
    inventoryUrl,
    autoStorage: env.AUTO_STORAGE === "true",
    provider: env.REQUEST_PROVIDER === "arr" ? "arr" : "overseerr",
    name: live ? env.SERVER_NAME || "My library" : "Reelspace demo",
    db: env.DATABASE_PATH || path.join(process.cwd(), "data", live ? "reelspace.sqlite" : "demo.sqlite"),
    writes: live && env.ENABLE_REQUESTS === "true",
    pool: pool * GB,
    ownerQuota: ownerGB * GB,
    safetyGB,
    rates: rates as Record<string, number>,
  }
}
