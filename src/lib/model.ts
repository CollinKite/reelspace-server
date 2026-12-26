export const GB = 1_000_000_000
export type Kind = "movie" | "tv"
export type Role = "admin" | "user"
export type Access = "active" | "paused" | "pending"
export type Status =
  | "pending"
  | "sending"
  | "queued"
  | "ready"
  | "removal"
  | "attention"
  | "declined"
  | "cancelled"
  | "removed"
  | "shared"
export type Decision =
  "approve" | "decline" | "cancel" | "remove" | "restore" | "share" | "verify" | "complete"
export type External = "available" | "requested" | "partial"
export interface Season {
  number: number
  episodes: number
  external?: External
}
export interface Media {
  catalogFetchedAt?: number
  catalogMissing?: true | "artwork"
  localMetadata?: boolean
  artworkFetchedAt?: number
  id: string
  kind: Kind
  title: string
  year: number
  synopsis: string
  genres: string[]
  poster?: string
  backdrop?: string
  rating?: number
  runtime?: number
  certification?: string
  seasons?: Season[]
  external?: External
  plexUrl?: string
  tvdbId?: number
  seriesProfile?: number
  diskFormat?: string
  suggestedSeason?: number
  recovery?: { profileId: number; seasons: number[] }
  episodeMismatch?: number[]
}
export interface StoredSeason {
  number: number
  added?: number
  imported?: number
  plexUrl?: string
  episodes: number
  total?: number
  bytes: number
  files: number
}
export interface LibraryTitle {
  media: Media
  imported?: number
  added: number
  bytes: number
  files: number
  seasons: StoredSeason[]
  profileId?: number
  profileName?: string
  linked?: boolean
}
export interface LibrarySummary {
  movies: number
  shows: number
  seasons: number
  episodes: number
  files: number
  movieBytes: number
  diskOnly: number
  tvBytes: number
  bytes: number
  updated: number
}
export interface Volume {
  total: number
  free: number
  allocated: number
  missing: number
  externalPending: number
  fragments: number
  unmatched: number
}

export interface Playback {
  name: string
  at: number
  kind: Kind
  title: string
  mediaId?: string
  season?: number
  episode?: number
  event: "watched" | "marked" | "resume"
  percent?: number
}
export type ReviewRule = "keep" | "later" | "clear"
export interface StoredUnit {
  id: string
  media: Media
  season?: number
  bytes: number
  files: number
  added: number
  imported?: number
  profileName?: string
  protected?: boolean
  reviewAfter?: number
  revision: number
}
export interface ReviewUnit extends StoredUnit {
  reason:
    | "eligible"
    | "protected"
    | "later"
    | "recent"
    | "resume"
    | "active"
    | "uncertain"
    | "requested"
    | "new"
    | "offline"
  lastPlayed?: number
  plays: number
  viewers: number
  lastActivity?: number
  inProgress: number
  reviewAt?: number
}
export interface RemovedUnit {
  id: string
  legacy?: boolean
  media: Media
  season?: number
  added: number
  imported?: number
  removed: number
  bytes: number
  files: number
  profileName?: string
}
export interface ReviewReport {
  units: ReviewUnit[]
  events: Playback[]
  archive: RemovedUnit[]
  days: number
  synced: number
  free: number
  truncated: boolean
  historyAvailable: boolean
  driveAvailable: boolean
}
export interface Profile {
  id: number
  kind: Kind
  name: string
  rate: number // decimal GB per hour
  preferred: boolean
}
export interface SpaceRequest {
  id: string
  quota: number
  created: number
  status: "pending" | "granted" | "declined"
  message?: string
  reply?: string
}
export interface Person {
  id: string
  name: string
  role: Role
  access: Access
  quota: number
  movieProfile: number
  tvProfile: number
  used: number
  reserved: number
  owner: boolean
  autoApprove?: boolean
  revision: number
  plexId?: string
  space?: SpaceRequest
}
// A transfer describes only the downloads matched to this request. Percent
// imported is independent, especially for a series with more episodes to air.
export interface Transfer {
  stage:
    | "waiting"
    | "queued"
    | "downloading"
    | "paused"
    | "importing"
    | "checking"
    | "partial"
    | "blocked"
    | "failed"
    | "unavailable"
  checkedAt: number
  jobs?: number
  received?: number
  total?: number
  eta?: number
  importedEpisodes?: number
  expectedEpisodes?: number
}
export interface Entry {
  id: string
  ownerId: string
  media: Media
  profileId: number
  profileName: string
  seasons: number[]
  estimate: number
  actual?: number
  seasonBytes?: Record<string, number>
  status: Status
  created: number
  updated: number
  approvedAt?: number
  autoApproved?: boolean
  completedAt?: number
  transfer?: Transfer
  note?: string
  remoteId?: number
  provider?: "overseerr" | "arr"
  origin?: "plex"
  measured?: boolean
  inventoryHold?: boolean
  verifyAfter?: number
  returnedToShared?: boolean
  sharedPending?: boolean
  reacquire?: boolean
  progress?: number
}
export interface Invite {
  id: string
  email: string
  quota: number
  movieProfile: number
  tvProfile: number
  autoApprove?: boolean
  expires: number
}
export interface EventItem {
  id: string
  at: number
  action: string
  actor: string
  detail: string
}
export interface State {
  demo: boolean
  serverName: string
  me: Person
  profiles: Profile[]
  entries: Entry[]
  saved: Media[]
  availability: Record<string, External>
  seasonAvailability: Record<string, Record<string, External>>
  seriesProfiles: Record<string, number>
  library?: LibrarySummary
  diskFormats?: Record<string, string>
  users?: Person[]
  invites?: Invite[]
  history?: EventItem[]
  server?: {
    capacity: number
    allocated: number
    overage?: number
    shared: number
    used: number
    reserved: number
    writes: boolean
    services: string[]
    lastSync?: number
    error?: string
    safetyGB: number
    volumes?: Record<Kind, number>
    outstanding?: number
    volume?: Volume & {
      automatic: boolean
      ceiling: number
      credited: number
      limit: number
    }
  }
  warning?: string
}
export interface Catalog {
  movies: Media[]
  shows: Media[]
  features: Media[]
  library?: Media[]
  streaming?: { name: string; ids: string[] }[]
}
export interface DirectoryItem {
  name: string
  plexId: string
}
export interface Identity {
  id: string
  name: string
  email?: string
}
export const statusNames: Record<Status, string> = {
  pending: "Awaiting approval",
  sending: "Sending",
  queued: "Processing",
  ready: "Available",
  removal: "Removal requested",
  attention: "Needs review",
  declined: "Declined",
  cancelled: "Cancelled",
  removed: "Removed",
  shared: "Shared library",
}
export function charging(status: Status) {
  return !["declined", "cancelled", "removed", "shared"].includes(status)
}
export function cost(entry: Entry) {
  if (!charging(entry.status)) return 0
  if (entry.status === "ready" || entry.status === "removal") return entry.actual ?? entry.estimate
  return Math.max(entry.estimate, entry.actual ?? 0)
}
export function sharedCost(entry: Entry) {
  if (entry.status !== "shared") return 0
  return entry.sharedPending ? Math.max(entry.estimate, entry.actual ?? 0) : (entry.actual ?? entry.estimate)
}
export function describeSize(bytes: number, precise = false) {
  const value = Math.abs(bytes)
  const sign = bytes < 0 ? "−" : ""
  if (value > 0 && value < GB / 10) return sign + Math.max(1, Math.ceil(value / 1e6)) + " MB"
  const divisor = value >= 1000 * GB ? 1000 * GB : GB
  return (
    sign + Number((value / divisor).toFixed(precise || divisor > GB ? 2 : 1)) + (divisor > GB ? " TB" : " GB")
  )
}
export function describeTime(minutes?: number) {
  if (!minutes) return ""
  return [minutes >= 60 ? Math.floor(minutes / 60) + "h" : "", minutes % 60 ? (minutes % 60) + "m" : ""]
    .filter(Boolean)
    .join(" ")
}
export function profileOf(
  profiles: Profile[],
  person: Pick<Person, "movieProfile" | "tvProfile">,
  kind: Kind,
) {
  const key = kind === "movie" ? person.movieProfile : person.tvProfile
  return profiles.find((p) => p.kind === kind && p.id === key)
}
export function estimate(media: Media, profile: Profile, seasons: number[] = []) {
  const minutes = media.runtime || (media.kind === "movie" ? 125 : 55)
  const episodes =
    media.kind === "movie"
      ? 1
      : (media.seasons || [])
          .filter((s) => seasons.includes(s.number))
          .reduce((sum, s) => sum + s.episodes, 0)
  // Always round up to the next 100 MB. The server repeats this using trusted metadata.
  return Math.ceil((minutes * episodes * profile.rate) / 6) * (GB / 10)
}
export function remaining(person: Person) {
  return person.quota - person.used - person.reserved
}
// Once an import has exceeded a limit, those bytes already consume part of the pool.
export function commitment(person: Person) {
  return Math.max(person.quota, person.used + person.reserved)
}
export function unassigned(server: NonNullable<State["server"]>) {
  return server.capacity - server.allocated - server.shared - (server.overage || 0)
}
export function statusFor(media: Media, state: State): External | undefined {
  return state.availability[media.id] || media.external
}
export function seasonState(media: Media, state: State, n: number): External | undefined {
  return (
    state.seasonAvailability[media.id]?.[String(n)] || media.seasons?.find((s) => s.number === n)?.external
  )
}
export function freeSeasons(media: Media, state: State) {
  if (
    media.kind !== "tv" ||
    media.external === "available" ||
    (media.external && !media.seasons?.some((s) => s.external))
  )
    return []
  return (media.seasons || []).filter((s) => !seasonState(media, state, s.number))
}
export function namesForSeasons(numbers: number[]) {
  if (!numbers.length) return ""
  return numbers.length === 1 ? "Season " + numbers[0] : "Seasons " + numbers.join(", ")
}
export function canChooseSeasons(entry: Entry) {
  if (entry.media.kind !== "tv" || !entry.actual || !entry.seasonBytes || entry.seasons.length < 2)
    return false
  const amounts = entry.seasons.map((n) => entry.seasonBytes![n])
  return (
    amounts.every((s) => Number.isSafeInteger(s) && s > 0) &&
    amounts.reduce((sum, value) => sum + value, 0) === entry.actual
  )
}
