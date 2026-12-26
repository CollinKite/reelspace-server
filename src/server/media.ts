import { z } from "zod"
import { demoMedia, demoProfiles, sampleCatalog } from "../lib/demo"
import {
  GB,
  type Catalog,
  type External,
  type DirectoryItem,
  type Entry,
  type Kind,
  type LibraryTitle,
  type Media,
  type RemovedUnit,
  type Profile,
} from "../lib/model"
import type { Config, Endpoint } from "./config"
import { demand, offline, Problem } from "./errors"
import { tmdbRecord } from "./tmdb"
import { pastEvents, importHistory } from "./past-import"
import type { Store } from "./store"
import { recoveryOptions, recoveryCommand, noOpenRequests, type Recovery, type Selection } from "./reacquire"
import { buildIndex, contains, plexLink, readSnapshot, type QueueItem, type Index } from "./inventory"

const genres: Record<number, string> = {
  28: "Action",
  12: "Adventure",
  16: "Animation",
  35: "Comedy",
  80: "Crime",
  99: "Documentary",
  18: "Drama",
  10751: "Family",
  14: "Fantasy",
  36: "History",
  27: "Horror",
  10402: "Music",
  9648: "Mystery",
  10749: "Romance",
  878: "Sci-Fi",
  53: "Thriller",
  10752: "War",
  37: "Western",
  10759: "Action",
  10762: "Kids",
  10763: "News",
  10764: "Reality",
  10765: "Sci-Fi",
  10766: "Soap",
  10767: "Talk",
  10768: "War",
}
const positive = z.number().int().positive()
const nullableText = z.string().nullish()
const serviceName = (kind: Kind) => (kind === "movie" ? "radarr" : "sonarr")
const seasonSchema = z.object({
  createdAt: nullableText,
  updatedAt: nullableText,
  seasonNumber: z.number(),
  status: z.number().nullish(),
  status4k: z.number().nullish(),
})
function providerStatus(scores: (number | null | undefined)[]): External | undefined {
  return scores.includes(5)
    ? "available"
    : scores.includes(4)
      ? "partial"
      : scores.some((v) => v === 2 || v === 3)
        ? "requested"
        : undefined
}
function selectedStatus(media: Media, numbers: number[]) {
  if (media.kind === "movie" || media.external === "available" || !media.seasons?.some((s) => s.external))
    return media.external
  return media.seasons.find((s) => numbers.includes(s.number) && s.external)?.external
}
const infoSchema = z.object({
  id: positive,
  mediaType: nullableText,
  adult: z.boolean().nullish(),
  title: nullableText,
  name: nullableText,
  overview: nullableText,
  posterPath: nullableText,
  backdropPath: nullableText,
  firstAirDate: nullableText,
  releaseDate: nullableText,
  voteAverage: z.number().nullish(),
  runtime: z.number().nullish(),
  episodeRunTime: z.array(z.number()).nullish(),
  genreIds: z.array(z.number()).nullish(),
  genres: z.array(z.object({ name: z.string() })).nullish(),
  externalIds: z.object({ tvdbId: z.number().nullish() }).nullish(),
  seasons: z
    .array(z.object({ seasonNumber: z.number(), episodeCount: z.number(), airDate: nullableText }))
    .nullish(),
  mediaInfo: z
    .object({
      seasons: z.array(seasonSchema).nullish(),
      createdAt: nullableText,
      updatedAt: nullableText,
      downloadStatus: z.array(z.unknown()).nullish(),
      downloadStatus4k: z.array(z.unknown()).nullish(),
      requests: z
        .array(
          z.object({
            status: z.number().nullish(),
            createdAt: nullableText,
            seasons: z.array(seasonSchema).nullish(),
          }),
        )
        .nullish(),
      status: z.number().nullish(),
      status4k: z.number().nullish(),
      ratingKey: z.union([z.string(), z.number()]).nullish(),
      tvdbId: z.number().nullish(),
    })
    .nullish(),
})
const serverSchema = z.object({
  id: z.number().int().nonnegative(),
  is4k: z.boolean(),
  isDefault: z.boolean(),
  activeProfileId: positive,
  activeDirectory: z.string(),
})
const rootSchema = z.object({
  path: z.string(),
  freeSpace: z.number().nullish(),
  accessible: z.boolean().optional(),
})
const profileSchema = z.object({ id: positive, name: z.string() })
const arrSchema = z.object({
  id: positive,
  qualityProfileId: positive,
  rootFolderPath: nullableText,
  images: z.array(z.object({ coverType: z.string(), remoteUrl: nullableText })).nullish(),
  title: nullableText,
  year: z.number().nullish(),
  overview: nullableText,
  added: nullableText,
  monitored: z.boolean().optional(),
  tmdbId: z.number().nullish(),
  tvdbId: z.number().nullish(),
  hasFile: z.boolean().optional(),
  sizeOnDisk: z.number().optional(),
  movieFile: z.object({ size: z.number().optional(), path: nullableText, dateAdded: nullableText }).nullish(),
  seasons: z
    .array(
      z.object({
        seasonNumber: z.number(),
        monitored: z.boolean().optional(),
        statistics: z
          .object({
            sizeOnDisk: z.number().optional(),
            episodeFileCount: z.number().optional(),
            totalEpisodeCount: z.number().optional(),
            episodeCount: z.number().optional(),
          })
          .nullish(),
      }),
    )
    .nullish(),
})
export interface Routing {
  kind: Kind
  serverId: number
  folder: string
  profiles: Profile[]
  free: number
}
export interface Inspection {
  exists: boolean
  managerId?: number
  importedEpisodes?: number
  expectedEpisodes?: number
  profileId?: number
  complete?: boolean
  bytes?: number
  seasonBytes?: Record<string, number>
  progress?: number
  declined?: boolean
  failed?: boolean
  external?: Media["external"]
  plexUrl?: string
}
const art = (file: string | null | undefined, size: string) =>
  file && /^\/[a-zA-Z0-9_-]+\.(?:jpg|png|webp)$/i.test(file)
    ? "https://image.tmdb.org/t/p/" + size + file
    : undefined
function parse<T>(schema: z.ZodType<T>, response: unknown, service = "Overseerr") {
  const result = schema.safeParse(response)
  if (!result.success)
    throw new Problem("Unexpected response from " + service + ". Check the connected service.", 502, "schema")
  return result.data
}
const unique = (list: Media[]) => Array.from(new Map(list.map((m) => [m.id, m])).values())
// Subscription catalogs only. In particular Apple TV Store and Amazon Video
// have different provider IDs for their à la carte listings.
const usSubscriptions = [
  [8, "Netflix"],
  [350, "Apple TV"],
  [9, "Prime Video"],
  [15, "Hulu"],
  [337, "Disney+"],
] as const
const location = z.object({
  originCountry: z.array(z.string()).optional(),
  origin_country: z.array(z.string()).optional(),
  originalLanguage: z.string().optional(),
  original_language: z.string().optional(),
})
export class MediaServices {
  constructor(
    public config: Config,
    private request: typeof fetch = fetch,
  ) {}
  private async call(
    endpoint: Endpoint | undefined,
    path: string,
    service: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!endpoint) throw offline(service)
    let response: Response
    try {
      response = await this.request(endpoint.url + path, {
        method: body ? "POST" : "GET",
        headers: {
          ...(service === "TMDB"
            ? { Authorization: "Bearer " + endpoint.key }
            : { "X-Api-Key": endpoint.key }),
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        cache: "no-store",
        redirect: "error",
        signal: signal ?? AbortSignal.timeout(body ? 22000 : 12000),
      })
    } catch {
      throw offline(service)
    }
    if (response.status === 404) throw new Problem(service + " could not find that item.", 404, "missing")
    if (!response.ok)
      throw new Problem(
        service + " returned " + response.status + ". Check the connection and request status.",
        502,
        "upstream",
      )
    try {
      return await response.json()
    } catch {
      throw offline(service)
    }
  }
  private seerr(path: string, body?: unknown, signal?: AbortSignal) {
    return this.call(this.config.overseerr, "/api/v1/" + path, "Overseerr", body, signal)
  }
  private catalog(seerrPath: string, tmdbPath: string, signal?: AbortSignal) {
    if (!this.config.direct) return this.seerr(seerrPath, undefined, signal)
    return this.call(
      { url: "https://api.themoviedb.org/3", key: this.config.direct.readToken },
      "/" + tmdbPath,
      "TMDB",
      undefined,
      signal,
    )
  }
  private arr(kind: Kind, path: string, body?: unknown) {
    return this.call(
      this.config[serviceName(kind)],
      "/api/v3/" + path,
      kind === "movie" ? "Radarr" : "Sonarr",
      body,
    )
  }
  private normalize(input: unknown, kind?: Kind): Media | undefined {
    const check = infoSchema.safeParse(this.config.direct ? tmdbRecord(input) : input)
    if (!check.success) return
    const v = check.data
    const type = kind || v.mediaType,
      title = v.title || v.name
    if (
      v.adult ||
      !title ||
      (type !== "tv" && type !== "movie") ||
      (kind && v.mediaType && v.mediaType !== kind)
    )
      return
    const scores = [v.mediaInfo?.status, v.mediaInfo?.status4k]
    const status = providerStatus(scores)
    const episodes = new Map<number, External>()
    for (const season of v.mediaInfo?.seasons || []) {
      const existing = providerStatus([season.status, season.status4k])
      if (existing) episodes.set(season.seasonNumber, existing)
    }
    for (const req of v.mediaInfo?.requests || []) {
      if (req.status === 3) continue
      for (const season of req.seasons || [])
        if (season.status !== 3 && !episodes.has(season.seasonNumber))
          episodes.set(season.seasonNumber, "requested")
    }
    const ratingKey = String(v.mediaInfo?.ratingKey ?? "")
    const server = this.config.plexServerId
    const time = type === "movie" ? v.runtime : v.episodeRunTime?.find((t) => t > 0)
    return {
      id: type + "-" + v.id,
      kind: type,
      title: title.slice(0, 210),
      synopsis: (v.overview || "").slice(0, 2500),
      year: parseInt((v.releaseDate || v.firstAirDate || "").slice(0, 4)) || 0,
      rating: v.voteAverage ? Math.round(v.voteAverage * 10) / 10 : undefined,
      runtime: time && time > 0 ? Math.ceil(time) : undefined,
      genres: v.genres?.map((g) => g.name) || (v.genreIds || []).map((id) => genres[id]).filter(Boolean),
      seasons: v.seasons
        ?.filter(
          (s) =>
            s.seasonNumber > 0 && s.episodeCount > 0 && (!s.airDate || Date.parse(s.airDate) <= Date.now()),
        )
        .map((s) => ({
          number: s.seasonNumber,
          episodes: s.episodeCount,
          external: episodes.get(s.seasonNumber),
        })),
      poster: art(v.posterPath, "w500"),
      backdrop: art(v.backdropPath, "w1280"),
      external: status,
      tvdbId: v.externalIds?.tvdbId || v.mediaInfo?.tvdbId || undefined,
      plexUrl: plexLink(server, ratingKey),
    }
  }
  private async list(path: string, tmdbPath: string, kind?: Kind) {
    const { results } = parse(
      z.object({ results: z.array(z.unknown()) }),
      await this.catalog(path, tmdbPath),
      this.config.direct ? "TMDB" : "Overseerr",
    )
    return unique(results.map((r) => this.normalize(r, kind)).filter((v): v is Media => !!v))
  }
  private tvShelf?: { until: number; value: Promise<Pick<Catalog, "shows" | "streaming">> }
  private popularUS() {
    if (this.tvShelf && this.tvShelf.until > Date.now()) return this.tvShelf.value
    const value = this.loadUS()
    const ttl = 5 * 60_000
    this.tvShelf = { value, until: Date.now() + ttl }
    // Release the last response even if no one opens Discover again.
    setTimeout(() => {
      if (this.tvShelf?.value === value) this.tvShelf = undefined
    }, ttl).unref()
    // Share concurrent reads. Retry promptly if a service was temporarily unavailable.
    void value.then(
      (result) => {
        if (this.tvShelf?.value === value && result.streaming?.length !== usSubscriptions.length)
          this.tvShelf.until = Date.now() + 30_000
      },
      () => {
        if (this.tvShelf?.value === value) this.tvShelf = undefined
      },
    )
    return value
  }
  private async loadUS() {
    const shelves = await Promise.allSettled(
      usSubscriptions.map(async ([provider, name]) => {
        const params = { page: "1", language: "en-US" }
        // Overseerr 1.34 treats language here as ISO 639-1, so en-US returns an empty shelf.
        const overseerr = new URLSearchParams({
          ...params,
          language: "en",
          sortBy: "popularity.desc",
          watchRegion: "US",
          watchProviders: String(provider),
        })
        const direct = new URLSearchParams({
          ...params,
          sort_by: "popularity.desc",
          watch_region: "US",
          with_watch_providers: String(provider),
          with_watch_monetization_types: "flatrate",
          with_origin_country: "US",
          with_original_language: "en",
          include_adult: "false",
        })
        const { results } = parse(
          z.object({ results: z.array(z.unknown()) }),
          await this.catalog("discover/tv?" + overseerr, "discover/tv?" + direct),
          this.config.direct ? "TMDB" : "Overseerr",
        )
        const items = unique(
          results.flatMap((record) => {
            const info = location.safeParse(record)
            if (!info.success) return []
            const { originCountry, origin_country, originalLanguage, original_language } = info.data
            if (
              !(originCountry ?? origin_country)?.includes("US") ||
              (originalLanguage ?? original_language) !== "en"
            )
              return []
            const item = this.normalize(record, "tv")
            return item ? [item] : []
          }),
        ).slice(0, 10)
        return { name, items }
      }),
    )
    const available = shelves.flatMap((r) =>
      r.status === "fulfilled" && r.value.items.length ? [r.value] : [],
    )
    // Round-robin so the first few cards represent all five services. A
    // simulcast is a single card with membership in each relevant filter.
    const shows = unique(
      Array.from({ length: 10 }, (_, i) =>
        available.flatMap(({ items }) => (items[i] ? [items[i]] : [])),
      ).flat(),
    )
    return {
      shows,
      streaming: available.map(({ name, items }) => ({ name, ids: items.map((item) => item.id) })),
    }
  }
  async discover(): Promise<Catalog> {
    if (!this.config.live) return sampleCatalog
    const [movies, shows] = await Promise.allSettled([
      this.list("discover/movies", "movie/popular", "movie"),
      this.popularUS(),
    ])
    const films = movies.status === "fulfilled" ? movies.value : []
    const series = shows.status === "fulfilled" ? shows.value.shows : []
    if (!films.length && !series.length) throw offline(this.config.direct ? "TMDB" : "Overseerr")
    const features = [...films, ...series].filter((m) => m.backdrop && m.synopsis && !m.external).slice(0, 4)
    return {
      movies: films,
      shows: series,
      streaming: shows.status === "fulfilled" ? shows.value.streaming : [],
      features: features.length ? features : [...films, ...series].filter((m) => m.backdrop).slice(0, 4),
    }
  }
  async search(query: string, page = 1) {
    if (!this.config.live)
      return page === 1
        ? demoMedia.filter((m) =>
            [m.title, ...m.genres, String(m.year)].join(" ").toLowerCase().includes(query.toLowerCase()),
          )
        : []
    const params = "?query=" + encodeURIComponent(query) + "&page=" + page
    return this.list("search" + params, "search/multi" + params + "&include_adult=false")
  }
  async detail(id: string): Promise<Media> {
    return (await this.lookup(id)).media
  }
  async selection(id: string, history: RemovedUnit[]): Promise<Selection> {
    const { media, info } = await this.lookup(id)
    if (!history.length || !this.config.live || !this.config.inventoryUrl) return { media }
    const checkWork = info?.status === 3 || info?.seasons?.some((s) => s.status === 3)
    const [manager, other] = await Promise.all([
      this.manager(media.kind),
      !this.config.direct && checkWork
        ? noOpenRequests(media.id, (path) => this.seerr(path)).catch(() => undefined)
        : undefined,
    ])
    return recoveryOptions(
      media,
      history,
      info ?? undefined,
      manager,
      (path) => this.arr(media.kind, path),
      other,
    )
  }
  private async lookup(
    id: string,
  ): Promise<{ media: Media; info?: z.infer<typeof infoSchema>["mediaInfo"] }> {
    if (!this.config.live) {
      const media = demoMedia.find((m) => m.id === id)
      demand(media, "Title not found in this demo library.", 404, "missing")
      return { media }
    }
    const { media, raw } = await this.catalogDetail(id)
    const type = media.kind
    if (type === "movie" && this.config.direct) media.external = (await this.inspect(media, [])).external
    if (type === "tv" && media.tvdbId && media.seasons?.length) {
      const series = await this.findSeries(media.tvdbId)
      if (series) {
        media.seriesProfile = series.qualityProfileId
        for (const season of media.seasons) {
          const stored = series.seasons?.find((s) => s.seasonNumber === season.number)
          const count = stored?.statistics?.episodeFileCount || 0
          const expected = stored?.statistics?.totalEpisodeCount || season.episodes
          if (count && count >= expected) season.external = "available"
          else if (count) season.external = "partial"
          else if (stored?.monitored && series.monitored !== false) season.external ||= "requested"
          else if (this.config.provider === "arr") season.external ||= "requested"
        }
        if (media.seasons.every((s) => s.external === "available")) media.external = "available"
        else if (media.seasons.some((s) => s.external === "partial" || s.external === "available"))
          media.external = "partial"
        else if (media.seasons.some((s) => s.external === "requested")) media.external = "requested"
      }
    }
    return { media, info: this.config.direct ? undefined : (infoSchema.parse(raw).mediaInfo ?? undefined) }
  }
  async catalogDetail(id: string, signal?: AbortSignal) {
    demand(/^(movie|tv)-[1-9]\d{0,9}$/.test(id), "Invalid media identifier.")
    const [type, key] = id.split("-")
    const path = type + "/" + key
    const raw = await this.catalog(
      path,
      type === "tv" ? path + "?append_to_response=external_ids" : path,
      signal,
    )
    const media = this.normalize(raw, type as Kind)
    demand(media && media.id === id, "This title is unavailable.", 404, "missing")
    // Only detail records can become saved titles or requests. Catalog
    // listings stay identical across viewers and are never written to disk.
    media.catalogFetchedAt = Date.now()
    return { media, raw }
  }
  private async findSeries(tvdbId: number) {
    const results = parse(z.array(arrSchema), await this.arr("tv", "series?tvdbId=" + tvdbId), "Sonarr")
    return results.find((i) => i.tvdbId === tvdbId)
  }
  async ensureAbsent(media: Media, numbers: number[], removal = false) {
    if (!this.config.inventoryUrl) return
    const raw = await readSnapshot(this.config.inventoryUrl, this.request)
    demand(
      !contains(raw, media, numbers),
      removal
        ? "The files are still in Plex. Storage hasn’t been released."
        : "Plex already has this selection. No duplicate request was sent.",
      409,
      removal ? "still_present" : "duplicate",
    )
    demand(
      !raw.missing && !raw.unmatchedTV,
      "Some Plex files couldn’t be read. Sync the library before continuing.",
      503,
      "inventory",
    )
    return raw.free
  }
  private async manager(kind: Kind) {
    const name = serviceName(kind)
    const items = parse(z.array(arrSchema), await this.arr(kind, kind === "movie" ? "movie" : "series"), name)
    return { items, queue: await this.queue(kind) }
  }
  async queue(kind: Kind, withIdentity = false) {
    const name = serviceName(kind)
    const queue: QueueItem[] = []
    const include = withIdentity ? (kind === "movie" ? "&includeMovie=true" : "&includeSeries=true") : ""
    const schema = z.object({
      totalRecords: z.number().int().nonnegative(),
      records: z.array(
        z.object({
          movieId: positive.nullish(),
          seriesId: positive.nullish(),
          seasonNumber: z.number().nullish(),
          sizeleft: z.number().nonnegative().nullish(),
          sizeLeft: z.number().nonnegative().nullish(),
          size: z.number().nonnegative().nullish(),
          status: nullableText,
          trackedDownloadState: nullableText,
          trackedDownloadStatus: nullableText,
          estimatedCompletionTime: nullableText,
          movie: z.object({ tmdbId: z.number().nullish() }).nullish(),
          series: z.object({ tvdbId: z.number().nullish() }).nullish(),
          downloadId: nullableText,
        }),
      ),
    })
    for (let page = 1; page <= 20; page++) {
      const result = parse(
        schema,
        await this.arr(kind, "queue?page=" + page + "&pageSize=250" + include),
        name,
      )
      for (const row of result.records) {
        const left = row.sizeleft ?? row.sizeLeft
        demand(
          left != null && Number.isSafeInteger(Math.ceil(left)),
          "Check the download queue before allocating storage.",
          503,
          "queue",
        )
        const eta = Date.parse(row.estimatedCompletionTime || "")
        queue.push({
          id: (kind === "movie" ? row.movieId : row.seriesId) ?? undefined,
          bytes: Math.ceil(left),
          total: row.size != null ? Math.ceil(row.size) : undefined,
          status: row.status?.toLowerCase(),
          tracked: row.trackedDownloadState?.toLowerCase(),
          health: row.trackedDownloadStatus?.toLowerCase(),
          eta: Number.isFinite(eta) ? eta : undefined,
          tmdbId: row.movie?.tmdbId ?? undefined,
          tvdbId: row.series?.tvdbId ?? undefined,
          downloadId: row.downloadId ?? undefined,
          season: row.seasonNumber ?? undefined,
        })
      }
      if (queue.length >= result.totalRecords) return queue
      if (!result.records.length) break
    }
    throw new Problem("Check the download queue before allocating storage.", 503, "queue")
  }
  async importPass(store: Store) {
    const [movie, tv, filmHistory, showHistory] = await Promise.all([
      this.manager("movie"),
      this.manager("tv"),
      pastEvents("movie", (path) => this.arr("movie", path)),
      pastEvents("tv", (path) => this.arr("tv", path)),
    ])
    return importHistory(store, "live", { movie, tv }, [...filmHistory, ...showHistory])
  }
  async activity() {
    const origin = this.config.inventoryUrl
    if (!origin) return
    const schema = z.object({
      version: z.literal(1),
      truncated: z.boolean(),
      events: z
        .array(
          z.object({
            name: z.string().min(1).max(100),
            at: z.number().int().nonnegative(),
            kind: z.enum(["movie", "tv"]),
            title: z.string().max(210),
            mediaId: z
              .string()
              .regex(/^(movie|tv|plex)-[1-9][0-9]*$/)
              .optional(),
            season: z.number().int().nonnegative().optional(),
            episode: z.number().int().nonnegative().optional(),
            event: z.enum(["watched", "marked", "resume"]),
            percent: z.number().int().min(1).max(99).optional(),
          }),
        )
        .max(100000),
    })
    try {
      const response = await this.request(origin + "/v1/activity", {
        method: "GET",
        cache: "no-store",
        redirect: "error",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(12000),
      })
      if (!response.ok) return
      const data = schema.parse(await response.json())
      data.events.sort((a, b) => b.at - a.at)
      return data
    } catch {
      return
    }
  }
  private seriesDates = new Map<number, { key: string; read: number; dates: Map<number, number> }>()
  private async importDates(index: Index) {
    const rows = index.managers.tv.items
    const showList = index.items.filter((item) => item.media.kind === "tv" && item.media.tvdbId)
    const files = z.array(
      z.object({
        seriesId: positive,
        seasonNumber: z.number().int().nonnegative(),
        dateAdded: nullableText,
        size: positive,
      }),
    )
    const worker = async () => {
      while (showList.length) {
        const show = showList.shift()!
        const id = rows.find((r) => r.tvdbId === show.media.tvdbId)?.id
        if (!id) continue
        const key = JSON.stringify([
          show.added,
          show.media.id,
          show.seasons.map((s) => [s.number, s.bytes, s.files]),
        ])
        let cache = this.seriesDates.get(id)
        if (!cache || cache.key !== key || Date.now() - cache.read > 15 * 60_000) {
          const dates = new Map<number, number>()
          try {
            const rows = files.parse(await this.arr("tv", "episodefile?seriesId=" + id))
            for (const season of show.seasons) {
              const selected = rows.filter((r) => r.seriesId === id && r.seasonNumber === season.number)
              const exact =
                selected.length === season.files && selected.reduce((n, i) => n + i.size, 0) === season.bytes
              const times = selected.map((i) => Date.parse(i.dateAdded || ""))
              if (exact && times.length && times.every((n) => n > 0))
                dates.set(season.number, Math.max(...times))
            }
          } catch {
            /* Season-level Plex added dates are the fallback. */
          }
          this.seriesDates.set(id, (cache = { key, read: Date.now(), dates }))
        }
        for (const season of show.seasons) season.imported = cache.dates.get(season.number)
      }
    }
    await Promise.all([worker(), worker(), worker()])
  }
  // Sonarr can leave a season monitored even after unmonitoring every
  // episode removed in Plex. Require episode-level evidence in that case.
  private async confirmEmpty(
    index: Index,
    previous: LibraryTitle[],
    entries: Pick<Entry, "media" | "seasons">[],
  ) {
    const shows = new Map<number, Set<number>>()
    for (const before of [...previous, ...entries]) {
      const tvdb = before.media.tvdbId
      if (!tvdb || before.media.kind !== "tv") continue
      const current = index.items.find((i) => i.media.tvdbId === tvdb)
      for (const part of before.seasons) {
        const season = typeof part === "number" ? part : part.number
        if (current?.seasons.some((s) => s.number === season)) continue
        if (!shows.has(tvdb)) shows.set(tvdb, new Set())
        shows.get(tvdb)!.add(season)
      }
    }
    for (const series of index.managers.tv.items) {
      const checks = series.tvdbId ? shows.get(series.tvdbId) : undefined
      if (!checks) continue
      const empty =
        series.seasons?.filter(
          (s) =>
            checks.has(s.seasonNumber) &&
            s.monitored &&
            s.statistics?.episodeFileCount === 0 &&
            s.statistics?.sizeOnDisk === 0,
        ) ?? []
      if (!empty.length) continue
      try {
        const episodes = z
          .array(
            z.object({
              seasonNumber: z.number().int(),
              seriesId: positive,
              hasFile: z.boolean(),
              monitored: z.boolean(),
            }),
          )
          .parse(await this.arr("tv", "episode?seriesId=" + series.id))
        for (const s of empty) {
          const items = episodes.filter((x) => x.seriesId === series.id && x.seasonNumber === s.seasonNumber)
          if (items.length && items.every((x) => !x.hasFile && !x.monitored)) s.allUnmonitored = true
        }
      } catch {
        /* Leave the charge in place if the extra check fails. */
      }
    }
  }
  async inventory(
    profiles: Profile[],
    previous: LibraryTitle[],
    entries: Entry[],
    prior: Pick<Entry, "media" | "seasons">[] = [],
  ) {
    if (!this.config.inventoryUrl) return
    const [raw, movie, tv] = await Promise.all([
      readSnapshot(this.config.inventoryUrl, this.request),
      this.manager("movie"),
      this.manager("tv"),
    ])
    const index = buildIndex(raw, { movie, tv }, profiles, this.config.plexServerId, previous, entries)
    // Posters are optional. Enrich only new records with missing artwork,
    // using the configured catalog, never a Plex-provided external URL.
    const missing = index.items.filter((t) => !t.media.poster && !t.media.id.startsWith("plex-")).slice(0, 24)
    const budget = AbortSignal.timeout(3500)
    const worker = async () => {
      while (missing.length && !budget.aborted) {
        const t = missing.shift()!
        const path = t.media.id.replace("-", "/")
        try {
          const remote = this.normalize(await this.catalog(path, path, budget), t.media.kind)
          if (remote?.id === t.media.id && remote.poster) {
            t.media.poster = remote.poster
            t.media.artworkFetchedAt = Date.now()
          }
        } catch {
          /* The local library is still available without artwork. */
        }
      }
    }
    await Promise.all([
      this.importDates(index),
      this.confirmEmpty(index, previous, [...entries, ...prior]),
      ...Array.from({ length: 2 }, worker),
    ])
    return index
  }
  async directory(): Promise<DirectoryItem[]> {
    if (!this.config.live)
      return [
        { plexId: "fake-1", name: "Taylor Martin" },
        { plexId: "fake-2", name: "Chris Park" },
      ]
    if (this.config.direct) return []
    const people: DirectoryItem[] = []
    for (let page = 0; page < 20; page++) {
      const { results } = parse(
        z.object({
          results: z.array(
            z.object({ plexId: z.number().nullish(), plexUsername: nullableText, displayName: nullableText }),
          ),
        }),
        await this.seerr("user?take=100&skip=" + page * 100),
      )
      for (const u of results)
        if (u.plexId)
          people.push({ name: u.plexUsername || u.displayName || "Plex member", plexId: String(u.plexId) })
      if (results.length < 100) break
    }
    return people
  }
  async routing(kind: Kind): Promise<Routing> {
    if (!this.config.live)
      return {
        kind,
        serverId: 0,
        folder: "",
        free: 10000 * GB,
        profiles: demoProfiles.filter((p) => p.kind === kind),
      }
    const name = serviceName(kind)
    const direct = this.config.direct?.[kind]
    const [instances, rawProfiles, rawFolders] = await Promise.all([
      direct ? undefined : this.seerr("service/" + name),
      this.arr(kind, "qualityprofile"),
      this.arr(kind, "rootfolder"),
    ])
    const target = direct
      ? { id: 0, activeDirectory: direct.folder, activeProfileId: direct.profileId }
      : parse(z.array(serverSchema), instances).find((s) => s.isDefault && !s.is4k)
    demand(target, "Set a default " + name + " server in Overseerr.", 503, "profile")
    const info = direct
      ? undefined
      : parse(
          z.object({ profiles: z.array(profileSchema), rootFolders: z.array(rootSchema) }),
          await this.seerr("service/" + name + "/" + target.id),
        )
    const arrProfiles = parse(z.array(profileSchema), rawProfiles, name)
    const folder = parse(z.array(rootSchema), rawFolders, name).find((r) => r.path === target.activeDirectory)
    demand(
      folder &&
        folder.accessible !== false &&
        (!info || info.rootFolders.some((r) => r.path === folder.path)),
      "The " + name + " library folder is unavailable. Check the mount.",
      503,
      "storage",
    )
    demand(
      typeof folder.freeSpace === "number" && folder.freeSpace >= 0,
      "The media volume isn’t reporting capacity.",
      503,
      "storage",
    )
    const profiles = arrProfiles
      .filter((p) => !info || info.profiles.some((other) => p.id === other.id && p.name === other.name))
      .map((p) => {
        const fallback = /2160|ultra.?hd|4k/i.test(p.name)
          ? 16
          : /720/i.test(p.name) && !p.name.includes("1080")
            ? 2
            : /^SD$/i.test(p.name)
              ? 1
              : kind === "movie"
                ? 5
                : 3.5
        const rate = Number(this.config.rates[kind + "-" + p.id] ?? fallback)
        demand(rate > 0 && rate <= 500, "Invalid profile size estimate.", 503, "profile")
        return { ...p, rate, kind, preferred: p.id === target.activeProfileId }
      })
    demand(
      profiles.some((p) => p.preferred),
      "The default quality profile is missing from " + name + ".",
      503,
      "profile",
    )
    return { kind, serverId: target.id, profiles, free: folder.freeSpace, folder: folder.path }
  }
  async profiles() {
    const [movie, tv] = await Promise.all([this.routing("movie"), this.routing("tv")])
    return [...movie.profiles, ...tv.profiles]
  }
  private async delivery(remoteId: number | undefined, provider: Config["provider"]) {
    if (!remoteId || provider !== "overseerr") return {}
    try {
      const req = parse(z.object({ status: z.number() }), await this.seerr("request/" + remoteId))
      if (req.status === 3) return { declined: true }
      return { external: "requested" as const, failed: req.status === 4 }
    } catch (e) {
      if (e instanceof Problem && e.status === 404) return {}
      throw e
    }
  }
  async inspect(
    media: Media,
    seasons: number[],
    remoteId?: number,
    provider = this.config.provider,
  ): Promise<Inspection> {
    const external = selectedStatus(media, seasons)
    if (!this.config.live) return { exists: !!external, external }
    const movie = media.kind === "movie",
      key = Number(media.id.split("-")[1])
    demand(movie || media.tvdbId, "This series has no TVDB match. Try another title.", 409, "unmatched")
    const endpoint = movie ? "movie?tmdbId=" + key : "series?tvdbId=" + media.tvdbId
    const results = parse(
      z.array(arrSchema),
      await this.arr(media.kind, endpoint),
      movie ? "Radarr" : "Sonarr",
    )
    const found = results.find((i) => (movie ? i.tmdbId === key : i.tvdbId === media.tvdbId))
    if (!found) {
      const delivery = await this.delivery(remoteId, provider)
      return {
        exists: false,
        external: external || delivery.external,
        plexUrl: media.plexUrl,
        declined: delivery.declined,
        failed: delivery.failed,
      }
    }
    if (movie) {
      const bytes = found.movieFile?.size || found.sizeOnDisk || 0
      const complete = bytes > 0 && found.hasFile !== false
      return {
        exists: true,
        managerId: found.id,
        profileId: found.qualityProfileId,
        bytes,
        complete,
        external: complete ? "available" : "requested",
        plexUrl: media.plexUrl,
      }
    }
    const selected = (found.seasons || []).filter((s) => seasons.includes(s.seasonNumber))
    let bytes = 0,
      files = 0,
      total = 0
    const seasonBytes: Record<string, number> = {}
    let complete = selected.length === seasons.length && selected.length > 0
    for (const season of selected) {
      const stat = season.statistics
      bytes += stat?.sizeOnDisk || 0
      seasonBytes[season.seasonNumber] = stat?.sizeOnDisk || 0
      const count = stat?.episodeFileCount || 0
      const expected =
        stat?.totalEpisodeCount ||
        media.seasons?.find((s) => s.number === season.seasonNumber)?.episodes ||
        stat?.episodeCount ||
        0
      files += count
      total += expected
      if (!expected || count < expected) complete = false
    }
    complete = complete && bytes > 0
    const exists =
      !!bytes ||
      selected.some((s) => s.monitored && found.monitored !== false) ||
      !!external ||
      provider === "arr"
    const delivery = exists ? {} : await this.delivery(remoteId, provider)
    return {
      exists,
      bytes,
      seasonBytes,
      managerId: found.id,
      importedEpisodes: files,
      expectedEpisodes: total || undefined,
      profileId: found.qualityProfileId,
      complete,
      progress: total ? Math.min(100, Math.round((100 * files) / total)) : 0,
      external: complete ? "available" : bytes > 0 ? "partial" : exists ? "requested" : delivery.external,
      declined: delivery.declined,
      failed: delivery.failed,
      plexUrl: media.plexUrl,
    }
  }
  async verifySearch(entry: Entry) {
    const age = Date.now() - entry.updated
    demand(
      age >= 15 * 60_000,
      "Wait 15 minutes and check the download queue before releasing storage.",
      409,
      "in_flight",
    )
    const jobs = parse(
      z.array(z.object({ id: positive, name: z.string(), status: z.string() })),
      await this.arr(entry.media.kind, "command"),
      serviceName(entry.media.kind),
    )
    const job = jobs.find((j) => j.id === entry.remoteId)
    const terminal = (status: string) => ["completed", "failed", "aborted", "cancelled"].includes(status)
    demand(
      !jobs.some((j) => !terminal(j.status) && /search|download|import/i.test(j.name)) &&
        (job
          ? terminal(job.status) &&
            job.name === (entry.media.kind === "movie" ? "MoviesSearch" : "EpisodeSearch")
          : age >= 86_400_000),
      "Verify the search and queue in the media service. Unconfirmed searches are held for at least one day.",
      409,
      "in_flight",
    )
    // This second read also protects the case where a manager listing vanished.
    const manager = await this.manager(entry.media.kind)
    demand(
      !manager.queue.length,
      "Check the active download queue before releasing this request.",
      409,
      "in_flight",
    )
  }
  // Complete all provider lookups before the caller claims the pending request.
  // The returned function starts the single write immediately, with no more reads.
  async prepare(entry: Entry, route: Routing, plan?: Recovery): Promise<() => Promise<number>> {
    demand(this.config.live && this.config.writes, "Live requests are disabled.", 403, "disabled")
    const { media, profileId, seasons } = entry
    const movie = media.kind === "movie",
      tmdbId = Number(media.id.split("-")[1])
    demand(
      route.kind === media.kind &&
        route.profiles.some((p) => p.id === profileId && p.name === entry.profileName),
      "Profile changed. Request this title again.",
      409,
      "profile",
    )
    if (entry.reacquire) {
      demand(plan && this.config.inventoryUrl, "Check the removed title before approval.", 409, "stale")
      const command = recoveryCommand(plan, media, seasons, profileId, route.folder)
      return async () => {
        const response = parse(
          z.object({ id: positive, name: z.string(), status: z.string() }),
          await this.arr(media.kind, "command", command),
          serviceName(media.kind),
        )
        demand(
          response.name === command.name && ["queued", "started", "completed"].includes(response.status),
          "Check the search in the media service before retrying.",
          409,
          "delivery",
        )
        return response.id
      }
    }
    if (this.config.provider === "overseerr") {
      return async () => {
        const result = parse(
          z.object({ id: positive, profileId: z.number().nullish(), serverId: z.number().nullish() }),
          await this.seerr("request", {
            mediaType: media.kind,
            mediaId: tmdbId,
            is4k: false,
            serverId: route.serverId,
            profileId,
            rootFolder: route.folder,
            ...(movie ? {} : { seasons, tvdbId: media.tvdbId }),
          }),
        )
        demand(
          (result.profileId == null || result.profileId === profileId) &&
            (result.serverId == null || result.serverId === route.serverId),
          "Check the profile used by Overseerr.",
          409,
          "profile",
        )
        return result.id
      }
    }
    const resource = movie ? "movie" : "series"
    const matches = parse(
      z.array(z.record(z.string(), z.unknown())),
      await this.arr(
        media.kind,
        resource + "/lookup?term=" + (movie ? "tmdb:" + tmdbId : "tvdb:" + media.tvdbId),
      ),
      serviceName(media.kind),
    )
    const target = matches.find((m) => (movie ? m.tmdbId === tmdbId : m.tvdbId === media.tvdbId))
    demand(target && !target.id, "Check the existing library item before retrying.", 409, "duplicate")
    const available = movie
      ? []
      : parse(z.array(z.object({ seasonNumber: z.number().int().nonnegative() })), target.seasons, "Sonarr")
    if (!movie) {
      demand(
        !target.tmdbId || target.tmdbId === tmdbId,
        "The Sonarr and TMDB identifiers don’t match.",
        409,
        "unmatched",
      )
      demand(
        seasons.length > 0 &&
          seasons.every((n) => available.filter((s) => s.seasonNumber === n).length === 1),
        "Check the season numbers in Sonarr before adding this series.",
        409,
        "season",
      )
    }
    const options = movie
      ? { minimumAvailability: "released", addOptions: { searchForMovie: true } }
      : {
          seasonFolder: true,
          monitorNewItems: "none",
          seasons: available.map((s) => ({ ...s, monitored: seasons.includes(s.seasonNumber) })),
          addOptions: { searchForMissingEpisodes: true },
        }
    return async () => {
      const result = parse(
        z.object({ id: positive, qualityProfileId: positive }),
        await this.arr(media.kind, resource, {
          title: target.title,
          titleSlug: target.titleSlug,
          images: target.images,
          year: target.year,
          tmdbId,
          ...(movie ? {} : { tvdbId: media.tvdbId, seriesType: target.seriesType || "standard" }),
          rootFolderPath: route.folder,
          qualityProfileId: profileId,
          monitored: true,
          ...options,
        }),
        serviceName(media.kind),
      )
      demand(result.qualityProfileId === profileId, "Verify the profile on the server.", 409, "profile")
      return result.id
    }
  }
}
