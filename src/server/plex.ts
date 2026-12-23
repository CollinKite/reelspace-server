import { randomUUID } from "node:crypto"
import { z } from "zod"
import type { Identity } from "../lib/model"
import { demand, offline, Problem } from "./errors"
import { digest, nonce, Store, type Pin } from "./store"

const id = z.number().int().positive()
export class PlexSignIn {
  constructor(
    private store: Store,
    private request: typeof fetch = fetch,
  ) {}
  private async call(client: string, path: string, token?: string, post = false) {
    let res: Response
    try {
      res = await this.request("https://plex.tv/api/v2/" + path, {
        method: post ? "POST" : "GET",
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(12_000),
        headers: {
          Accept: "application/json",
          "X-Plex-Client-Identifier": client,
          "X-Plex-Product": "Reelspace",
          "X-Plex-Version": "1.0",
          ...(token ? { "X-Plex-Token": token } : {}),
        },
      })
    } catch {
      throw offline("Plex")
    }
    if ([401, 404, 410].includes(res.status))
      throw new Problem("Plex sign-in has expired. Please try again.", 410, "expired")
    if (!res.ok) throw offline("Plex")
    return res.json().catch(() => {
      throw offline("Plex")
    })
  }
  clientID(device: string) {
    return "reelspace-" + digest(this.store.config.origin + ":" + device).slice(0, 32)
  }
  async start(channel: Pin["channel"], device?: string, invite?: string) {
    const { config } = this.store
    demand(config.live, "Plex sign-in requires a connected server.", 403)
    if (invite)
      demand(
        this.store.one(
          "SELECT id FROM invites WHERE room='live' AND hash=? AND expires>?",
          digest(invite),
          Date.now(),
        ),
        "This invitation expired or has already been used.",
        410,
        "expired",
      )
    const client = this.clientID(device || randomUUID())
    const result = z
      .object({ id, code: z.string().min(4), expiresIn: z.number().optional() })
      .safeParse(await this.call(client, "pins?strong=true", undefined, true))
    if (!result.success) throw offline("Plex")
    const { id: pinId, code, expiresIn } = result.data
    const challenge = nonce()
    const expires = Date.now() + Math.min(expiresIn || 300, 600) * 1000
    this.store.startPin(challenge, {
      id: pinId,
      client,
      invite: invite ? digest(invite) : undefined,
      expires,
      channel,
    })
    const args = new URLSearchParams({
      clientID: client,
      code,
      "context[device][product]": "Reelspace",
      forwardUrl: config.origin + (channel === "native" ? "/plex-complete" : "/?plex=return"),
    })
    return { challenge, url: "https://app.plex.tv/auth#?" + args, expires }
  }
  async finish(challenge: string, channel: Pin["channel"], previous?: string, device?: string) {
    const pin = this.store.getPin(challenge)
    demand(pin.channel === channel, "Start sign-in on this device.", 403)
    if (channel === "web")
      demand(
        device && pin.client === this.clientID(device),
        "Continue sign-in in the same browser.",
        403,
        "device",
      )
    const result = z
      .object({ id, authToken: z.string().nullish() })
      .safeParse(await this.call(pin.client, "pins/" + pin.id))
    if (!result.success || result.data.id !== pin.id) throw offline("Plex")
    if (!result.data.authToken) return null
    // The Plex token is used once, here. It is never persisted, logged, or returned to a client.
    const account = z
      .object({
        id,
        username: z.string().nullish(),
        title: z.string().nullish(),
        email: z.string().nullish(),
        confirmed: z.boolean().optional(),
        restricted: z.boolean().optional(),
      })
      .safeParse(await this.call(pin.client, "user", result.data.authToken))
    if (!account.success) throw offline("Plex")
    const user = account.data
    demand(
      !user.restricted && user.confirmed !== false,
      "Use a verified, unrestricted Plex account.",
      403,
      "restricted",
    )
    if (pin.invite)
      demand(
        user.confirmed === true,
        "Confirm your email with Plex before using this invitation. You can also sign in without it and ask your admin for access.",
        403,
        "unverified",
      )
    const identity: Identity = {
      id: String(user.id),
      name: (user.username || user.title || "Plex member").slice(0, 80),
      email: user.email || undefined,
    }
    return this.store.login(challenge, identity, previous)
  }
}
