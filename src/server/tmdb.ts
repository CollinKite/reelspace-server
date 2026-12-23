import { z } from "zod"

// Project only catalog fields. Library status and ownership always come from the
// configured media services and the local ledger.
const record = z.object({
  id: z.number().int().positive(),
  media_type: z.enum(["movie", "tv"]).optional(),
  adult: z.boolean().optional(),
  title: z.string().nullish(),
  name: z.string().nullish(),
  overview: z.string().nullish(),
  poster_path: z.string().nullish(),
  backdrop_path: z.string().nullish(),
  first_air_date: z.string().nullish(),
  release_date: z.string().nullish(),
  vote_average: z.number().nullish(),
  runtime: z.number().int().nonnegative().nullish(),
  episode_run_time: z.array(z.number().int().nonnegative()).nullish(),
  genre_ids: z.array(z.number().int()).nullish(),
  genres: z.array(z.object({ name: z.string() })).nullish(),
  external_ids: z.object({ tvdb_id: z.number().int().positive().nullish() }).nullish(),
  seasons: z
    .array(
      z.object({
        season_number: z.number().int().nonnegative(),
        episode_count: z.number().int().nonnegative(),
        air_date: z.string().nullish(),
      }),
    )
    .nullish(),
})
export function tmdbRecord(input: unknown) {
  const result = record.safeParse(input)
  if (!result.success) return
  const data = result.data
  return {
    id: data.id,
    mediaType: data.media_type,
    adult: data.adult,
    title: data.title,
    name: data.name,
    overview: data.overview,
    posterPath: data.poster_path,
    backdropPath: data.backdrop_path,
    firstAirDate: data.first_air_date,
    releaseDate: data.release_date,
    voteAverage: data.vote_average,
    runtime: data.runtime,
    episodeRunTime: data.episode_run_time,
    genreIds: data.genre_ids,
    genres: data.genres,
    externalIds: { tvdbId: data.external_ids?.tvdb_id },
    seasons: data.seasons?.map((season) => ({
      seasonNumber: season.season_number,
      episodeCount: season.episode_count,
      airDate: season.air_date,
    })),
  }
}
