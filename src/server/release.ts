import { readFileSync } from "node:fs"
import path from "node:path"
import { timingSafeEqual } from "node:crypto"
import { z } from "zod"

const schema = z.object({
  bundleId: z.string().regex(/^[a-zA-Z0-9.-]+$/),
  version: z.string().regex(/^[0-9.]+$/),
  build: z.string().regex(/^[0-9.]+$/),
  minimum: z.string(),
  sdk: z.string(),
  devices: z.number().int().positive(),
  validUntil: z.string(),
  signing: z.enum(["ad-hoc", "development"]).default("development"),
  size: z.number().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
})
export function release(key?: string) {
  const dir = process.env.RELEASE_DIR
  const token = process.env.INSTALL_KEY
  const origin = process.env.APP_ORIGIN
  if (!dir || !origin || !origin.startsWith("https://") || !token || !/^[A-Za-z0-9_-]{32,80}$/.test(token))
    return
  if (
    typeof key === "string" &&
    (!/^[A-Za-z0-9_-]+$/.test(key) ||
      key.length !== token.length ||
      !timingSafeEqual(Buffer.from(token), Buffer.from(key)))
  )
    return
  try {
    const info = schema.parse(JSON.parse(readFileSync(path.join(dir, "release.json"), "utf8")))
    return {
      info,
      token,
      base: origin.replace(/\/$/, "") + "/install/" + token,
      path: path.join(dir, "Reelspace.ipa"),
    }
  } catch {
    return
  }
}
export function manifest(build: NonNullable<ReturnType<typeof release>>) {
  const { base, info } = build
  const ipa = base + "/Reelspace.ipa?build=" + info.build
  const icons = new URL(base).origin + "/icons/"
  const asset = (kind: string, url: string) =>
    "<dict><key>kind</key><string>" + kind + "</string><key>url</key><string>" + url + "</string></dict>"
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "https://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>items</key><array><dict>
<key>assets</key><array>
${asset("software-package", ipa)}
${asset("display-image", icons + "icon-64.png")}
${asset("full-size-image", icons + "icon-512.png")}
</array><key>metadata</key><dict>
<key>bundle-identifier</key><string>${info.bundleId}</string>
<key>bundle-version</key><string>${info.build}</string>
<key>kind</key><string>software</string>
<key>title</key><string>Reelspace</string>
</dict></dict></array></dict></plist>`
}
