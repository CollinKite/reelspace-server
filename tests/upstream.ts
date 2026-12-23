// Synthetic upstream services. No mock credentials or test endpoints are part of the app.
import type { Config } from "../src/server/config"
import { GB } from "../src/lib/model"

export const owner = { id: 100, username: "Test Admin", email: "admin@example.test", confirmed: true }
export const alice = { id: 101, username: "Alice Example", email: "alice@example.test", confirmed: true }
export const bob = { id: 102, username: "Bob Example", email: "bob@example.test", confirmed: true }
export type Account = typeof owner & { restricted?: boolean }
export type Item = Record<string, unknown>
export const defaults: Config = {
  live: true,
  db: ":memory:",
  name: "Screening room",
  owner: "100",
  origin: "https://test.local",
  writes: true,
  pool: 160 * GB,
  ownerQuota: 60 * GB,
  safetyGB: 10,
  provider: "overseerr",
  rates: { "movie-4": 5, "tv-4": 3.5 },
  plexServerId: "fakeplex",
  overseerr: { url: "https://overseerr.invalid", key: "seerr-test" },
  radarr: { url: "https://radarr.invalid", key: "radarr-test" },
  sonarr: { url: "https://sonarr.invalid", key: "sonarr-test" },
}
export const standalone: Partial<Config> = {
  provider: "arr",
  overseerr: undefined,
  direct: {
    readToken: "direct-catalog-fixture",
    movie: { profileId: 4, folder: "/radarr" },
    tv: { profileId: 4, folder: "/sonarr" },
  },
}
export const standaloneEnvironment = {
  REQUEST_PROVIDER: "arr",
  OVERSEERR_URL: "",
  OVERSEERR_KEY: "",
  TMDB_READ_TOKEN: standalone.direct!.readToken,
  RADARR_ROOT_FOLDER: standalone.direct!.movie.folder,
  SONARR_ROOT_FOLDER: standalone.direct!.tv.folder,
  RADARR_PROFILE_ID: "4",
  SONARR_PROFILE_ID: "4",
}

const profiles = [
  { id: 4, name: "HD-1080p" },
  { id: 3, name: "HD-720p" },
  { id: 7, name: "Cinema UHD" },
]
const facts = {
  overview: "A synthetic title for integration testing.",
  voteAverage: 8.2,
  genres: [{ name: "Drama" }],
  backdropPath: "/hero.jpg",
  posterPath: "/example.jpg",
}
export const movie = (id: number): Item => ({
  ...facts,
  id,
  mediaType: "movie",
  title: id === 1 ? "First Light" : id === 2 ? "Second Wind" : "Cinema " + id,
  runtime: 120,
  releaseDate: "2024-08-20",
})
export const series = (id: number): Item => ({
  ...facts,
  id,
  mediaType: "tv",
  originCountry: ["US"],
  originalLanguage: "en",
  name: id === 1 ? "North Star" : "The Valley " + id,
  episodeRunTime: [30],
  firstAirDate: "2024-06-26",
  externalIds: { tvdbId: id + 200 },
  seasons: [
    { seasonNumber: 0, episodeCount: 1 },
    { seasonNumber: 1, episodeCount: 4 },
    { seasonNumber: 2, episodeCount: 3 },
    { seasonNumber: 3, episodeCount: 8, airDate: "2099-01-01" },
  ],
})
const response = (object: unknown, status = 200) => Response.json(object, { status })
const tmdbMovie = {
  id: 1,
  title: "First Light",
  adult: false,
  release_date: "2024-08-20",
  vote_average: 8.2,
  runtime: 120,
  overview: "A synthetic title for direct discovery.",
  backdrop_path: "/hero.jpg",
  poster_path: "/example.jpg",
  genre_ids: [18],
}
const tmdbShow = {
  origin_country: ["US"],
  original_language: "en",
  id: 1,
  name: "North Star",
  first_air_date: "2024-06-26",
  episode_run_time: [30],
  poster_path: "/example.jpg",
  genres: [{ name: "Drama" }],
  external_ids: { tvdb_id: 201 },
  seasons: [
    { season_number: 0, episode_count: 1 },
    { season_number: 1, episode_count: 4 },
    { season_number: 2, episode_count: 3 },
    { season_number: 3, episode_count: 8, air_date: "2099-01-01" },
  ],
}
export class Upstream {
  snapshot?: unknown
  activity: unknown = { version: 1, truncated: false, events: [] }
  seriesFiles: Item[] = []
  episodes: Item[] = []
  commands: Item[] = []
  onActivity?: () => void
  tvQueries: URLSearchParams[] = []
  providers?: Map<number, Item[]>
  movieQueue: Item[] = []
  tvQueue: Item[] = []
  account: Account = { ...owner }
  pinId = 200
  waiting = false
  pinExpired = false
  wrongPin = false
  readonly pins = new Map<number, { account: Account; client: string }>()
  readonly incoming: Array<{ host: string; path: string; method: string }> = []
  readonly sends: Array<{ host: string; body: Item }> = []
  movieRows: Item[] = []
  tvRows: Item[] = []
  titles = new Map<string, Item>()
  free = 400 * GB
  accessible = true
  folderMismatch = false
  mismatch = false
  profileMissing = false
  disconnected = false
  failedPost = false
  wrongProfileResponse = false
  requestStatus = 2
  requestRemoved = false
  requestPage?: Item
  discoverMoviesFail = false
  onSend?: () => Promise<void>
  onRead?: (path: string) => Promise<void>
  // Only used by the separate local E2E server.
  autoImport = false
  lookupOverride?: Item[]
  chooseAccount?: (client: string) => Account
  handle: typeof fetch = async (input, opts = {}) => {
    const url = new URL(input instanceof Request ? input.url : input.toString())
    const headers = new Headers(opts.headers)
    const method = opts.method || "GET"
    const host = url.hostname
    const path = url.pathname.replace(/^\/api\/v\d\//, "")
    this.incoming.push({ host, path, method })
    if (!["GET", "POST"].includes(method)) throw Error("Unexpected method " + method)
    if (opts.redirect !== "error" || opts.cache !== "no-store")
      throw Error("Expected private, direct service calls")
    if (host === "inventory.invalid") {
      if (
        method !== "GET" ||
        !["/v1/inventory", "/v1/activity"].includes(path) ||
        headers.has("x-api-key") ||
        headers.has("authorization")
      )
        return response({}, 403)
      if (path === "/v1/activity") {
        this.onActivity?.()
        return this.activity ? response(this.activity) : response({}, 503)
      }
      return this.snapshot ? response(this.snapshot) : response({}, 503)
    }
    if (host === "plex.tv") {
      const client = headers.get("x-plex-client-identifier") || ""
      if (!client.startsWith("reelspace-") || !headers.get("x-plex-product")) return response({}, 403)
      if (path === "pins" && method === "POST" && url.searchParams.get("strong") === "true") {
        const id = ++this.pinId
        this.pins.set(id, { client, account: { ...(this.chooseAccount?.(client) || this.account) } })
        return response({ id, code: "example-" + id, expiresIn: 300 })
      }
      if (path.startsWith("pins/")) {
        const id = Number(path.split("/")[1])
        if (this.pinExpired || this.pins.get(id)?.client !== client) return response({}, 410)
        return response({
          id: this.wrongPin ? 9999 : id,
          authToken: this.waiting ? null : "synthetic-plex-" + id,
        })
      }
      if (path === "user") {
        const token = headers.get("x-plex-token") || ""
        const pin = this.pins.get(Number(token.replace("synthetic-plex-", "")))
        if (!pin || pin.client !== client) return response({}, 401)
        return response(pin.account)
      }
      return response({}, 404)
    }
    if (this.disconnected) throw Error("Private upstream failure, should be sanitized")
    if (method === "GET" && this.onRead) await this.onRead(path)
    if (host === "api.themoviedb.org") {
      if (
        url.protocol !== "https:" ||
        method !== "GET" ||
        headers.has("x-api-key") ||
        headers.get("authorization") !== "Bearer " + standalone.direct!.readToken ||
        url.href.includes(standalone.direct!.readToken)
      )
        return response({}, 403)
      if (path === "/3/movie/popular")
        return this.discoverMoviesFail
          ? response({}, 502)
          : response({
              results: [tmdbMovie, tmdbMovie, { ...tmdbMovie, id: 2, adult: true }, { id: 7 }, null],
            })
      if (path === "/3/discover/tv") {
        if (
          url.searchParams.get("watch_region") !== "US" ||
          url.searchParams.get("with_watch_monetization_types") !== "flatrate" ||
          !url.searchParams.has("with_watch_providers")
        )
          return response({}, 400)
        return response({ results: [tmdbShow, { ...tmdbShow, id: 99, origin_country: ["JP"] }] })
      }
      if (path === "/3/search/multi" && url.searchParams.get("include_adult") === "false") {
        const query = url.searchParams.get("query")!.toLowerCase()
        const results: Item[] = [
          { ...tmdbMovie, media_type: "movie" },
          { ...tmdbShow, media_type: "tv" },
          { media_type: "person", id: 7, name: "First North" },
          { ...tmdbMovie, id: 4, media_type: "movie", adult: true },
        ]
        return response({
          results:
            url.searchParams.get("page") === "1"
              ? results.filter((r) =>
                  String(r.title || r.name)
                    .toLowerCase()
                    .includes(query),
                )
              : [],
        })
      }
      if (path === "/3/movie/1") return response(this.titles.get(path) || tmdbMovie)
      if (path === "/3/tv/1" && url.searchParams.get("append_to_response") === "external_ids")
        return response(this.titles.get(path) || tmdbShow)
      return response({}, 404)
    }
    if (headers.has("authorization")) throw Error("Catalog token leaked to media service")
    const service = host.split(".")[0] as "radarr" | "sonarr" | "overseerr"
    if (!defaults[service] || headers.get("x-api-key") !== defaults[service]?.key) return response({}, 401)
    if (method === "POST") {
      const body = JSON.parse(String(opts.body)) as Item
      this.sends.push({ host, body })
      await this.onSend?.()
      if (this.failedPost) throw Error("Ambiguous timeout")
      if (path === "command" && service !== "overseerr") {
        const task = { id: 988 + this.commands.length, name: body.name, status: "queued" }
        this.commands.push(task)
        return response(task)
      }
      if (path === "request" && service === "overseerr") {
        if (this.autoImport && body.mediaType === "movie") {
          this.movieRows.push({
            id: 77,
            tmdbId: body.mediaId,
            qualityProfileId: body.profileId,
            hasFile: true,
            sizeOnDisk: 8 * GB,
          })
        }
        return response({
          id: 900 + this.sends.length,
          profileId: this.wrongProfileResponse ? 13 : body.profileId,
          serverId: 0,
        })
      }
      if (this.autoImport && service === "radarr" && path === "movie")
        this.movieRows.push({
          id: 955,
          tmdbId: body.tmdbId,
          qualityProfileId: body.qualityProfileId,
          hasFile: true,
          sizeOnDisk: 8 * GB,
        })
      if (["movie", "series"].includes(path))
        return response({ id: 955, qualityProfileId: body.qualityProfileId })
      return response({}, 403)
    }
    if (service === "overseerr") {
      if (path === "discover/movies")
        return this.discoverMoviesFail
          ? response({}, 502)
          : response({ results: [movie(1), movie(2), movie(1), { ...movie(80), adult: true }, null] })
      if (path === "discover/tv") {
        this.tvQueries.push(url.searchParams)
        if (url.searchParams.get("watchRegion") !== "US" || url.searchParams.get("language") !== "en")
          return response({}, 400)
        if (this.providers) {
          const data = this.providers.get(Number(url.searchParams.get("watchProviders")))
          return data ? response({ results: data }) : response({}, 503)
        }
        return response({
          results:
            url.searchParams.get("watchProviders") === "350"
              ? [this.titles.get("tv/2") || series(2)]
              : [this.titles.get("tv/1") || series(1), this.titles.get("tv/2") || series(2)],
        })
      }
      if (path === "search") {
        const query = url.searchParams.get("query")?.toLowerCase() || ""
        const results = [
          movie(1),
          movie(2),
          series(1),
          series(2),
          { mediaType: "person", id: 33, name: "First Person" },
        ].filter((x) =>
          String(x.title || x.name)
            .toLowerCase()
            .includes(query),
        )
        return response({ results: url.searchParams.get("page") === "1" ? results : [] })
      }
      if (path === "request" && this.requestPage) return response(this.requestPage)
      if (path === "user")
        return response({
          results: [owner, alice, bob].map((p) => ({
            plexId: p.id,
            plexUsername: p.username,
            email: p.email,
          })),
        })
      if (path === "request/901")
        return this.requestRemoved ? response({}, 404) : response({ status: this.requestStatus })
      if (path.startsWith("service/")) {
        const folder = "/" + path.split("/")[1]
        if (path.endsWith("/0"))
          return response({
            profiles: this.mismatch ? [{ id: 4, name: "Other" }] : profiles,
            rootFolders: [{ path: this.folderMismatch ? "/wrong" : folder }],
          })
        return response([
          { id: 0, isDefault: true, is4k: false, activeDirectory: folder, activeProfileId: 4 },
        ])
      }
      if (/^(movie|tv)\/\d+$/.test(path)) {
        const [type, id] = path.split("/")
        return response(this.titles.get(path) || (type === "movie" ? movie(Number(id)) : series(Number(id))))
      }
      return response({}, 404)
    }
    if (path === "qualityprofile") return response(this.profileMissing ? profiles.slice(1) : profiles)
    if (path === "queue") {
      const records = service === "radarr" ? this.movieQueue : this.tvQueue
      return response({ records, totalRecords: records.length })
    }
    if (path === "rootfolder")
      return response([{ path: "/" + service, freeSpace: this.free, accessible: this.accessible }])
    if (path === "command") return response(this.commands)
    if (path === "episodefile") return response(this.seriesFiles)
    if (path === "episode") return response(this.episodes)
    if (path === "movie") return response(this.movieRows)
    if (path === "series") return response(this.tvRows)
    if (path.endsWith("/lookup")) {
      if (this.lookupOverride) return response(this.lookupOverride)
      const key = Number(url.searchParams.get("term")?.split(":")[1])
      return response([
        {
          title: "Matched title",
          titleSlug: "matched",
          year: 2024,
          tmdbId: service === "radarr" ? key : key - 200,
          tvdbId: service === "sonarr" ? key : undefined,
          seasons: [{ seasonNumber: 1 }, { seasonNumber: 2 }],
        },
      ])
    }
    return response({}, 404)
  }
}
