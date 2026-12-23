import { z } from "zod"
import { GB } from "../lib/model"
import { readConfig, type Config } from "./config"
import { demand, Problem } from "./errors"
import { MediaServices } from "./media"
import { PlexSignIn } from "./plex"
import { Library } from "./policy"
import { Store, type Session, type SessionScope } from "./store"
import { release } from "./release"
import { mergeAvailability } from "./inventory"
import { archive, protection, report } from "./retention"
import { previousRemovals } from "./reacquire"

const uuid = z.uuid()
const positive = z.number().int().positive()
const gb = positive.max(5_000_000).transform((v) => v * GB)
const mediaId = z.string().regex(/^[a-z0-9-]{1,40}$/)
const access = z.enum(["active", "paused"])
const grant = { quota: gb, movieProfile: positive, tvProfile: positive, autoApprove: z.boolean().optional() }
const empty = z.strictObject({})
const secret = z.string().regex(/^[a-zA-Z0-9_-]{43}$/)
export type Client = { channel: "native" | "web"; token?: string; ip: string; device?: string }
export type Packet = { body: object; token?: string; clear?: boolean }

export class Api {
  store: Store
  media: MediaServices
  library: Library
  plex: PlexSignIn
  constructor(
    public config: Config,
    request: typeof fetch = fetch,
  ) {
    this.store = new Store(config)
    this.media = new MediaServices(config, request)
    this.library = new Library(this.store, this.media)
    this.plex = new PlexSignIn(this.store, request)
  }
  private async signedIn(session: Session): Promise<Packet> {
    const { actor, token } = session
    const me = this.store.actor(actor, false, true)
    if (me.access === "active") {
      if (this.config.inventoryUrl || !this.store.room(actor.room).profiles.length)
        await this.library.refresh(actor)
      else void this.library.refresh(actor).catch(() => {})
    }
    return { body: { state: this.store.state(actor) }, token }
  }
  async handle(action: string, input: unknown, c: Client): Promise<Packet> {
    const store = this.store
    const webDevice =
      c.channel === "web" && c.device && /^[a-zA-Z0-9_-]{16,80}$/.test(c.device) ? c.device : undefined
    if (c.channel === "web" && ["plex-start", "plex-finish", "demo"].includes(action))
      demand(webDevice, "Reload Reelspace and sign in again on this device.", 403, "device")
    const scope: SessionScope =
      c.channel === "native" ? "native" : webDevice ? `web:${this.plex.clientID(webDevice)}` : "web:"
    if (action === "demo") {
      empty.parse(input)
      demand(!this.config.live, "Demo sessions are unavailable.", 403)
      store.limit("demo:" + c.ip, 80)
      return this.signedIn(store.demo(scope, c.token))
    }
    if (action === "plex-start") {
      store.limit("login:" + c.ip, 20)
      const { device, invite } = z
        .strictObject({
          device: z
            .string()
            .regex(/^[a-zA-Z0-9_-]{16,80}$/)
            .optional(),
          invite: secret.optional(),
        })
        .parse(input)
      demand(!webDevice || !device || device === webDevice, "Use the same browser to sign in.", 403, "device")
      return { body: await this.plex.start(c.channel, webDevice || device, invite) }
    }
    if (action === "plex-finish") {
      store.limit("poll:" + c.ip, 180)
      const { challenge } = z.strictObject({ challenge: secret }).parse(input)
      store.limit("pin:" + challenge, 90)
      const session = await this.plex.finish(challenge, c.channel, c.token, webDevice)
      if (!session) return { body: { waiting: true } }
      return this.signedIn(session)
    }
    if (action === "sign-out") {
      empty.parse(input)
      if (c.token) store.signOut(c.token, scope)
      return { body: { ok: true }, clear: true }
    }
    if (action === "session") {
      empty.parse(input)
      try {
        store.authenticate(c.token, scope)
      } catch (e) {
        if (e instanceof Problem && e.status === 401) return { body: { signedIn: false } }
        throw e
      }
      action = "state"
    }
    const a = store.authenticate(c.token, scope)
    store.limit("member:" + a.id, 300)
    if (action === "sign-out-all") {
      empty.parse(input)
      store.transaction(() => {
        store.actor(a, false, true)
        store.run("DELETE FROM sessions WHERE person=?", a.id)
        store.event(a, "Signed out on all devices", "All Reelspace sessions ended")
      })
      return { body: { ok: true }, clear: true }
    }
    if (action === "state") {
      empty.parse(input)
      if (store.actor(a, false, true).access === "active") {
        const room = store.room(a.room)
        if (this.config.inventoryUrl || !room.profiles.length) await this.library.refresh(a)
        else if (this.config.live && Date.now() - (room.lastSync || 0) > 60000)
          void this.library.refresh(a).catch(() => {})
        await this.library.refreshTransfers(a)
      }
      return { body: { state: store.state(a) } }
    }
    if (action === "delete-account") {
      z.strictObject({ confirm: z.literal("DELETE") }).parse(input)
      this.library.deleteAccount(a)
      return { body: { ok: true }, clear: true }
    }
    store.actor(a)
    if (
      this.config.inventoryUrl &&
      (["pool", "member", "invite", "add", "assign"].includes(action) ||
        (action === "space" && (input as { decision?: unknown } | null)?.decision === "grant"))
    ) {
      store.actor(a, true)
      if (action === "assign") store.limit("assign:" + a.id, 20)
      await this.library.refresh(a, action === "assign")
    }
    switch (action) {
      case "review":
      case "protection": {
        store.actor(a, true)
        demand(this.config.inventoryUrl, "Connect a Plex library to review storage.", 409, "inventory")
        store.limit("review:" + a.id, 45)
        if (action === "review") empty.parse(input)
        const change =
          action === "protection"
            ? z
                .strictObject({
                  id: z.string().regex(/^[a-z0-9-]{1,64}$/),
                  rule: z.enum(["keep", "later", "clear"]),
                  revision: positive,
                })
                .parse(input)
            : undefined
        await this.library.refresh(a)
        store.actor(a, true)
        const data = await this.media.activity()
        store.actor(a, true)
        if (change) protection(store, a, change.id, change.rule, change.revision)
        return { body: { review: report(store, a, data) } }
      }
      case "archive": {
        empty.parse(input)
        const admin = store.actor(a).role === "admin"
        return { body: { archive: archive(store, a.room).filter((record) => !record.legacy || admin) } }
      }
      case "library": {
        empty.parse(input)
        const library = store.inventory(a.room)
        return { body: { library } }
      }
      case "assign": {
        const change = z
          .strictObject({
            id: mediaId,
            person: uuid,
            revision: positive,
            seasons: z.array(positive).max(150),
            bytes: positive,
            quota: gb.optional(),
          })
          .parse(input)
        this.library.assign(a, change)
        break
      }
      case "installer": {
        empty.parse(input)
        demand(
          c.channel === "web" && this.config.live && store.actor(a, true).owner,
          "Only the server owner can open this installer.",
          403,
        )
        const build = release()
        demand(
          build && new URL(build.base).origin === this.config.origin,
          "There’s no private Apple build available.",
          404,
        )
        return { body: { url: "/install/" + build.token } }
      }
      case "switch": {
        demand(!this.config.live, "Demo sessions are unavailable.", 403)
        const { role } = z.strictObject({ role: z.enum(["admin", "user"]) }).parse(input)
        const target = store.people(a.room).find((p) => p.role === role && p.access === "active")
        demand(target, "No active demo member with this role.", 404)
        return this.signedIn(store.session({ room: a.room, id: target.id }, scope, c.token))
      }
      case "discover": {
        empty.parse(input)
        const local = store.inventory(a.room, 12).map((i) => i.media)
        const catalog = await this.media.discover().catch((e) => {
          if (!local.length) throw e
          return { movies: [], shows: [], features: [] }
        })
        store.actor(a)
        return { body: { catalog: local.length ? { ...catalog, library: local } : catalog } }
      }
      case "search": {
        const { query, page } = z
          .strictObject({ query: z.string().trim().min(1).max(100), page: positive.max(100).default(1) })
          .parse(input)
        const local =
          page === 1
            ? store
                .inventory(a.room)
                .filter((t) => t.media.title.toLowerCase().includes(query.toLowerCase()))
                .map((t) => t.media)
                .slice(0, 40)
            : []
        const remote = await this.media.search(query, page).catch((e) => {
          if (!local.length) throw e
          return []
        })
        store.actor(a)
        const results = [...local, ...remote.filter((m) => !local.some((i) => i.id === m.id))]
        return { body: { results } }
      }
      case "details": {
        const { id } = z.strictObject({ id: mediaId }).parse(input)
        const item = store.title(a.room, id)
        const previous = previousRemovals(store, a, id)
        const result =
          item && (item.media.kind === "movie" || id.startsWith("plex-"))
            ? item.media
            : await this.media
                .selection(id, previous)
                .then((s) => s.media)
                .catch((e) => {
                  if (item) return item.media
                  throw e
                })
        const media = mergeAvailability(result, item)
        store.actor(
          a,
          previous.some((r) => r.legacy),
        )
        return { body: { media, stored: item } }
      }
      case "directory": {
        empty.parse(input)
        store.actor(a, true)
        const directory = await this.media.directory()
        store.actor(a, true)
        const people = store.people(a.room)
        return {
          body: {
            directory: directory.filter(
              (p) => p.plexId !== this.config.owner && !people.some((u) => u.plexId === p.plexId),
            ),
          },
        }
      }
      case "save": {
        const { id, saved } = z.strictObject({ id: mediaId, saved: z.boolean() }).parse(input)
        await this.library.save(a, id, saved)
        break
      }
      case "request": {
        store.limit("requests:" + a.id, 30)
        const { id, seasons, profileId, estimate } = z
          .strictObject({
            id: mediaId,
            seasons: z.array(positive).max(150),
            profileId: positive,
            estimate: positive,
          })
          .parse(input)
        const entry = await this.library.request(a, id, seasons, profileId, estimate)
        return { body: { state: store.state(a), requestId: entry.id } }
      }
      case "decide": {
        const { id, decision, note, seasons } = z
          .strictObject({
            id: uuid,
            decision: z.enum([
              "approve",
              "decline",
              "cancel",
              "remove",
              "restore",
              "share",
              "verify",
              "complete",
            ]),
            note: z.string().trim().max(300).optional(),
            seasons: z.array(positive).min(1).max(150).optional(),
          })
          .parse(input)
        demand(decision === "remove" || !seasons, "Only a removal request can select seasons.")
        await this.library.decide(a, id, decision, decision === "decline" ? note : undefined, seasons)
        break
      }
      case "invite": {
        store.limit("invites:" + a.id, 20)
        const { email, ...permissions } = z
          .strictObject({ ...grant, email: z.string().trim().toLowerCase().max(254).pipe(z.email()) })
          .parse(input)
        const code = this.library.invite(a, email, permissions)
        return { body: { code, state: store.state(a) } }
      }
      case "revoke": {
        const { id } = z.strictObject({ id: uuid }).parse(input)
        this.library.revoke(a, id)
        break
      }
      case "add": {
        const { plexId, ...permissions } = z
          .strictObject({ ...grant, plexId: z.string().min(1).max(50) })
          .parse(input)
        await this.library.add(a, plexId, permissions)
        break
      }
      case "member": {
        const change = z
          .strictObject({ ...grant, revision: positive, access, role: z.enum(["admin", "user"]), id: uuid })
          .parse(input)
        this.library.update(a, change)
        break
      }
      case "pause": {
        const { id, revision } = z.strictObject({ id: uuid, revision: positive }).parse(input)
        this.library.pause(a, id, revision)
        break
      }
      case "space": {
        const command = z
          .discriminatedUnion("decision", [
            z.strictObject({
              decision: z.literal("ask"),
              quota: gb,
              message: z.string().trim().max(200).optional(),
            }),
            z.strictObject({ decision: z.literal("withdraw"), id: uuid }),
            z.strictObject({ decision: z.literal("dismiss"), id: uuid }),
            z.strictObject({ decision: z.literal("grant"), id: uuid }),
            z.strictObject({
              decision: z.literal("decline"),
              id: uuid,
              reply: z.string().trim().max(200).optional(),
            }),
          ])
          .parse(input)
        if (command.decision === "ask") store.limit("space:" + a.id, 5)
        this.library.space(a, command)
        break
      }
      case "pool": {
        const command = z
          .union([z.strictObject({ capacity: gb }), z.strictObject({ automatic: z.literal(true) })])
          .parse(input)
        this.library.pool(a, "capacity" in command ? command.capacity : undefined)
        break
      }
      case "sync": {
        empty.parse(input)
        store.limit("sync:" + a.id, 12)
        await this.library.refresh(a, true)
        store.cleanup()
        break
      }
      default:
        throw new Problem("Unknown action.", 404)
    }
    return { body: { state: store.state(a) } }
  }
}

let instance: Api | undefined
export function api() {
  return (instance ??= new Api(readConfig()))
}
