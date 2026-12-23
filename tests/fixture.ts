import assert from "node:assert/strict"
import type { TestContext } from "node:test"
import { Api, type Client, type Packet } from "../src/server/api"
import {
  GB,
  type State,
  type Media,
  type Person,
  type Catalog,
  type DirectoryItem,
  type LibraryTitle,
  type ReviewReport,
  type RemovedUnit,
} from "../src/lib/model"
import { Problem } from "../src/server/errors"
import type { Config } from "../src/server/config"
import { Upstream, defaults, owner, alice, type Account } from "./upstream"

export const grant = { quota: 30, movieProfile: 4, tvProfile: 4 }
export const film = { id: "movie-1", seasons: [], profileId: 4, estimate: 10 * GB }
export const show = { id: "tv-1", seasons: [1], profileId: 4, estimate: 7 * GB }
export function update(p: Person, changes: Record<string, unknown> = {}) {
  return {
    id: p.id,
    revision: p.revision,
    access: p.access,
    role: p.role,
    movieProfile: p.movieProfile,
    tvProfile: p.tvProfile,
    quota: p.quota / GB,
    ...changes,
  }
}
type Fields = {
  state: State
  requestId?: string
  url: string
  code: string
  challenge: string
  waiting: boolean
  media: Media
  catalog: Catalog
  directory: DirectoryItem[]
  results: Media[]
  library: LibraryTitle[]
  review: ReviewReport
  archive: RemovedUnit[]
  signedIn: boolean
}
export function result(packet: Packet) {
  return packet.body as Fields
}
export function check(code: number | string) {
  return (e: unknown) => {
    assert(e instanceof Problem)
    if (typeof code === "number") assert.equal(e.status, code, e.message)
    else assert.equal(e.code, code, e.message)
    return true
  }
}

export class Harness {
  upstream = new Upstream()
  api: Api
  constructor(t: TestContext, settings: Partial<Config> = {}) {
    this.api = new Api({ ...defaults, ...settings }, this.upstream.handle)
    t.after(() => this.api.store.db.close())
  }
  async call(action: string, input: unknown = {}, token?: string, channel: Client["channel"] = "web") {
    return this.api.handle(action, input, {
      token,
      channel,
      ip: "127.0.0.1",
      device: channel === "web" ? "test-web-browser-1234" : undefined,
    })
  }
  async start(account: Account = owner, invite?: string, channel: Client["channel"] = "web") {
    this.upstream.account = account
    const packet = await this.call(
      "plex-start",
      { invite, device: "test-web-browser-1234" },
      undefined,
      channel,
    )
    return result(packet)
  }
  async login(account: Account = owner, invite?: string, channel: Client["channel"] = "web") {
    const { challenge } = await this.start(account, invite, channel)
    const session = await this.call("plex-finish", { challenge }, undefined, channel)
    assert(session.token)
    return session.token
  }
  async users(quota = 30) {
    const admin = await this.login()
    await this.call("add", { plexId: String(alice.id), ...grant, quota }, admin)
    const member = await this.login(alice)
    return { admin, member }
  }
  async state(token: string) {
    return result(await this.call("state", {}, token)).state
  }
  async request(token: string, body: object = film) {
    const s = result(await this.call("request", body, token)).state
    const { id, seasons } = body as { id: string; seasons: number[] }
    const entry = s.entries.find(
      (e) =>
        e.ownerId === s.me.id &&
        e.status === "pending" &&
        e.media.id === id &&
        e.seasons.length === seasons.length &&
        e.seasons.every((n) => seasons.includes(n)),
    )
    assert(entry, "Expected the exact pending request")
    return entry
  }
  async decide(token: string, id: string, decision: string) {
    const s = result(await this.call("decide", { id, decision }, token)).state
    return s.entries.find((e) => e.id === id)!
  }
  async sync(token: string) {
    return result(await this.call("sync", {}, token)).state
  }
}
