import { readFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { manifest, release } from "./release"

const common = {
  "Cache-Control": "private, no-store, no-transform, max-age=0",
  "X-Robots-Tag": "noindex",
  "X-Content-Type-Options": "nosniff",
}
export async function installerDownload(key: string, file: string, head: boolean, range?: string) {
  if (!key || !file) return new Response(null, { status: 404, headers: common })
  const build = release(key)
  if (!build) return new Response(null, { status: 404, headers: common })
  if (file === "manifest.plist") {
    const xml = manifest(build)
    return new Response(head ? null : xml, {
      headers: {
        ...common,
        "Content-Type": "text/xml; charset=utf-8",
        "Content-Length": String(Buffer.byteLength(xml)),
      },
    })
  }
  if (file !== "Reelspace.ipa") return new Response(null, { status: 404, headers: common })
  const data = await readFile(build.path).catch(() => null)
  if (
    !data ||
    data.length !== build.info.size ||
    createHash("sha256").update(data).digest("hex") !== build.info.sha256
  )
    return new Response(null, { status: 503, headers: common })
  let first = 0,
    last = data.length - 1
  const headers = new Headers({
    ...common,
    "Content-Type": "application/octet-stream",
    "Content-Disposition": 'attachment; filename="Reelspace.ipa"',
    "Accept-Ranges": "bytes",
  })
  if (range) {
    const parts = range.match(/^bytes=(\d*)-(\d*)$/)
    if (parts && parts[1]) {
      first = Number(parts[1])
      if (parts[2]) last = Math.min(last, Number(parts[2]))
    } else if (parts && parts[2]) first = Math.max(0, data.length - Number(parts[2]))
    else first = data.length
    if (first > last)
      return new Response(null, {
        status: 416,
        headers: { ...common, "Content-Range": "bytes */" + data.length },
      })
    headers.set("Content-Range", "bytes " + first + "-" + last + "/" + data.length)
  }
  headers.set("Content-Length", String(last - first + 1))
  return new Response(head ? null : new Uint8Array(data.subarray(first, last + 1)), {
    headers,
    status: range ? 206 : 200,
  })
}
