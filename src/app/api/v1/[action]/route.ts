import { NextRequest, NextResponse } from "next/server"
import { ZodError } from "zod"
import { api } from "@/server/api"
import { Problem, demand } from "@/server/errors"

export const runtime = "nodejs"
const headers = { "Cache-Control": "private, no-store, max-age=0", "X-Content-Type-Options": "nosniff" }
async function readJson(req: NextRequest) {
  demand(req.headers.get("content-type")?.split(";")[0] === "application/json", "JSON is required.", 415)
  demand(Number(req.headers.get("content-length") || 0) <= 16_384, "Request is too large.", 413)
  const reader = req.body?.getReader()
  demand(reader, "Missing JSON.")
  const bytes: Uint8Array[] = []
  let length = 0
  while (true) {
    const chunk = await reader.read()
    if (chunk.done) break
    length += chunk.value.byteLength
    if (length > 16_384) {
      await reader.cancel()
      throw new Problem("Request is too large.", 413)
    }
    bytes.push(chunk.value)
  }
  try {
    return JSON.parse(Buffer.concat(bytes).toString("utf8"))
  } catch {
    throw new Problem("Invalid JSON.")
  }
}
export async function POST(req: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  try {
    const service = api()
    const { action } = await params
    const channel = req.headers.get("x-reelspace")
    const origin = req.headers.get("origin")
    const expected =
      service.config.origin || new URL(req.nextUrl.protocol + "//" + req.headers.get("host")).origin
    const secure = expected.startsWith("https://")
    const name = secure ? "__Host-reelspace" : "reelspace"
    demand(channel === "web" || channel === "native", "This request needs an app client.", 403)
    if (channel === "web") {
      demand(
        origin === expected && !req.headers.has("authorization"),
        "Sign in from the server’s own address.",
        403,
        "origin",
      )
    } else {
      demand(
        !origin && !req.headers.has("sec-fetch-site") && !req.cookies.has(name),
        "Use the native app.",
        403,
        "origin",
      )
    }
    const token =
      channel === "native"
        ? req.headers.get("authorization")?.match(/^Bearer ([\w-]{43})$/)?.[1]
        : req.cookies.get(name)?.value
    const ip =
      req.headers.get("x-real-ip") || req.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || "local"
    const device = channel === "web" ? req.headers.get("x-reelspace-device") || undefined : undefined
    const packet = await service.handle(action, await readJson(req), { token, ip, channel, device })
    const res = NextResponse.json(
      { ...packet.body, ...(packet.token && channel === "native" ? { token: packet.token } : {}) },
      { headers },
    )
    if (channel === "web" && (packet.token || packet.clear))
      res.cookies.set(name, packet.token || "", {
        secure,
        httpOnly: true,
        path: "/",
        sameSite: "lax",
        maxAge: packet.clear ? 0 : (service.config.live ? 14 : 7) * 86400,
      })
    return res
  } catch (e) {
    const p =
      e instanceof Problem
        ? e
        : e instanceof ZodError
          ? new Problem("Check the details and try again.")
          : new Problem("The server couldn’t complete this action. Please try again.", 500, "server")
    if (p.status === 500) console.error("Reelspace action error", e instanceof Error ? e.name : "unknown")
    return NextResponse.json({ error: p.message, code: p.code }, { status: p.status, headers })
  }
}
