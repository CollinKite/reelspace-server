import type { NextApiRequest, NextApiResponse } from "next"
import { installerDownload } from "@/server/download"

// The App Router's response adapter drops Content-Length even for an explicit
// HEAD response. Write the verified length directly to the HTTP response so
// the iOS installer can inspect and resume a private package.
export const config = { api: { bodyParser: false, responseLimit: "32mb" } }
export default async function download(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader("Cache-Control", "private, no-store, no-transform, max-age=0")
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD")
    return res.status(405).end()
  }
  const { key, file } = req.query
  if (typeof key !== "string" || typeof file !== "string") return res.status(404).end()
  const reply = await installerDownload(key, file, req.method === "HEAD", req.headers.range)
  reply.headers.forEach((value, name) => res.setHeader(name, value))
  res.status(reply.status)
  if (!reply.body) return res.end()
  res.end(Buffer.from(await reply.arrayBuffer()))
}
