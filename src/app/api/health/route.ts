import { api } from "@/server/api"
export const dynamic = "force-dynamic"
export function GET() {
  try {
    api().store.one("SELECT 1 AS ok")
    return Response.json({ ok: true, version: 1 }, { headers: { "Cache-Control": "no-store" } })
  } catch {
    return Response.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } })
  }
}
