import { NextResponse, type NextRequest } from "next/server"
export function proxy(req: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64")
  const dev = process.env.NODE_ENV === "development"
  const policy = [
    "default-src 'self'",
    "script-src 'self' 'nonce-" + nonce + "' 'strict-dynamic'" + (dev ? " 'unsafe-eval'" : ""),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://image.tmdb.org",
    "font-src 'self'",
    "connect-src 'self'" + (dev ? " ws: wss:" : ""),
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; ")
  const headers = new Headers(req.headers)
  headers.set("Content-Security-Policy", policy)
  const res = NextResponse.next({ request: { headers } })
  res.headers.set("Content-Security-Policy", policy)
  return res
}
export const config = {
  matcher: ["/", "/privacy", "/plex-complete", "/install", "/install/:key", "/support/:path*"],
}
