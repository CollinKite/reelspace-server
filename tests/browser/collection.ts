import { createHash } from "node:crypto"
import { GB } from "../../src/lib/model"
import { demoMedia, sample } from "../../src/lib/demo"
import { movie, series, type Upstream } from "../upstream"

// Fictional collection. Artwork requests in the browser are served from public/art.
export function loadCollection(mock: Upstream, scenario = false) {
  if (scenario) {
    for (const [key, id] of [
      ["empire", 1],
      ["drifters", 2],
    ] as const) {
      const t = sample(key)
      mock.titles.set("tv/" + id, {
        ...series(id),
        name: t.title,
        overview: t.synopsis,
        posterPath: "/" + t.id + ".jpg",
      })
    }
  }
  const items = demoMedia
    .filter((t) => !scenario || !["empire", "drifters"].includes(t.id))
    .map((t, i) => {
      const tmdbId = 100 + i
      const tv = t.kind === "tv"
      const seasons = (t.seasons || []).map((s) => ({
        number: s.number,
        episodes: s.episodes,
        files: s.episodes,
        bytes: s.episodes * GB,
      }))
      const existing = seasons.slice()
      if (scenario && t.id === "riptide") seasons.splice(1)
      const bytes = tv ? seasons.reduce((n, s) => n + s.bytes, 0) : (12 + i) * GB
      const files = tv ? seasons.reduce((n, s) => n + s.files, 0) : 1
      const tvdbId = tv ? tmdbId + 200 : undefined
      mock.titles.set(t.kind + "/" + tmdbId, {
        ...(tv ? series(tmdbId) : movie(tmdbId)),
        title: t.title,
        name: t.title,
        overview: t.synopsis,
        posterPath: "/" + t.id + ".jpg",
        seasons: existing.map((s) => ({ seasonNumber: s.number, episodeCount: s.episodes })),
      })
      const manager = {
        id: tmdbId,
        tmdbId,
        tvdbId,
        qualityProfileId: 4,
        hasFile: true,
        sizeOnDisk: bytes,
        seasons: existing.map((s) => ({
          seasonNumber: s.number,
          statistics: {
            episodeCount: s.episodes,
            totalEpisodeCount: s.episodes,
            episodeFileCount: seasons.includes(s) ? s.files : 0,
            sizeOnDisk: seasons.includes(s) ? s.bytes : 0,
          },
        })),
      }
      if (tv) mock.tvRows.push(manager)
      else if (i !== 0) mock.movieRows.push(manager)
      return {
        kind: t.kind,
        tmdbId,
        tvdbId,
        key: 50 + i,
        title: t.title,
        year: t.year,
        added: 1720000000000 - i * 3600000,
        synopsis: t.synopsis,
        files,
        bytes,
        seasons,
      }
    })
  const seriesForHistory = items.find((t) => t.kind === "tv")!
  const movieForHistory = items.find((t) => t.kind === "movie")!
  const longAgo = items.filter((t) => t.kind === "movie")[1]
  const old = Date.now() - 52 * 86400000
  mock.activity = {
    version: 1,
    truncated: false,
    events: [
      {
        at: Date.now() - 900000,
        name: "Alex Sunshine",
        title: movieForHistory.title,
        kind: "movie",
        mediaId: "movie-" + movieForHistory.tmdbId,
        event: "resume",
        percent: 43,
      },
      {
        at: Date.now() - 86400000,
        name: "Mia Chen",
        title: seriesForHistory.title,
        kind: "tv",
        mediaId: "tv-" + seriesForHistory.tmdbId,
        season: 1,
        episode: 2,
        event: "watched",
      },
      {
        at: old,
        name: "Alex Sunshine",
        title: seriesForHistory.title,
        kind: "tv",
        mediaId: "tv-" + seriesForHistory.tmdbId,
        season: 1,
        episode: 1,
        event: "watched",
      },
      {
        at: Date.now() - 120 * 86400000,
        name: "Mia Chen",
        kind: "movie",
        title: longAgo.title,
        mediaId: "movie-" + longAgo.tmdbId,
        event: "watched",
      },
      { at: old - 88000, name: "Mia Chen", title: "The Long Road", kind: "movie", event: "marked" },
    ],
  }
  const path = "/radarr/Disc.iso"
  mock.movieRows.push({
    tmdbId: 800,
    id: 1111,
    title: "Disc edition",
    year: 2001,
    qualityProfileId: 4,
    hasFile: true,
    movieFile: { size: 6 * GB, path },
  })
  mock.titles.set("movie/800", { ...movie(800), posterPath: "/ferryman.jpg" })
  const match = createHash("sha256").update(path).digest("hex")
  mock.snapshot = {
    version: 1,
    total: 1000 * GB,
    free: 110 * GB,
    allocated: items.reduce((n, i) => n + i.bytes, 0),
    items,
    missing: 0,
    files: items.reduce((n, i) => n + i.files, 0),
    fragments: 31 * GB,
    extras: [{ bytes: 6 * GB, allocated: 6 * GB, format: "ISO", match }],
  }
}
