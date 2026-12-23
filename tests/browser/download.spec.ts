import { test, expect } from "@playwright/test"
import { spawn } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { once } from "node:events"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

// Test the real standalone server over HTTP. Testing the route function alone
// cannot detect response headers stripped by an adapter or compression layer.
test("the private installer advertises the exact size on the wire, including HEAD and resumed downloads", async ({
  request,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "reelspace-wire-"))
  const key = randomBytes(24).toString("hex")
  const bytes = randomBytes(48_000)
  const origin = "http://127.0.0.1:3439"
  const host = "https://cinema.example.test"
  const filename = join(folder, "Reelspace.ipa")
  writeFileSync(filename, bytes)
  writeFileSync(
    join(folder, "release.json"),
    JSON.stringify({
      bundleId: "org.example.Reelspace",
      version: "1.0",
      build: "7",
      minimum: "18.0",
      sdk: "iphoneos27.3",
      devices: 1,
      validUntil: "2099-01-01",
      signing: "ad-hoc",
      size: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    }),
  )
  const server = spawn(process.execPath, [".next/standalone/server.js"], {
    env: {
      PATH: process.env.PATH,
      HOSTNAME: "127.0.0.1",
      PORT: "3439",
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      DATABASE_PATH: ":memory:",
      REELSPACE_MODE: "demo",
      APP_ORIGIN: host,
      INSTALL_KEY: key,
      RELEASE_DIR: folder,
    },
    stdio: "ignore",
  })
  try {
    const root = origin + "/install/" + key + "/"
    const file = root + "Reelspace.ipa?build=7"
    await expect
      .poll(async () => {
        if (server.exitCode !== null) throw Error("Could not start the isolated installer on port 3439.")
        return request.get(root + "manifest.plist?build=7", { timeout: 2000 }).then(
          (r) => r.status(),
          () => 0,
        )
      })
      .toBe(200)
    const xml = await request.get(root + "manifest.plist?build=7")
    expect(await xml.text()).toContain(host + "/install/" + key + "/Reelspace.ipa?build=7")
    for (const [url, length] of [
      [root + "manifest.plist?build=7", (await xml.body()).length],
      [file, bytes.length],
    ] as const) {
      for (const method of ["GET", "HEAD"]) {
        const reply = await request.fetch(url, { method, headers: { "Accept-Encoding": "gzip" } })
        expect(reply.status()).toBe(200)
        expect(reply.headers()["content-length"]).toBe(String(length))
        expect(reply.headers()["cache-control"]).toContain("no-store")
        expect(reply.headers()["content-encoding"]).toBeUndefined()
        if (method === "HEAD") expect((await reply.body()).length).toBe(0)
        else if (url === file) expect((await reply.body()).equals(bytes)).toBeTruthy()
      }
    }
    for (const method of ["GET", "HEAD"]) {
      const partial = await request.fetch(file, { method, headers: { range: "bytes=123-456" } })
      expect(partial.status()).toBe(206)
      expect(partial.headers()["content-range"]).toBe("bytes 123-456/48000")
      expect(partial.headers()["content-length"]).toBe("334")
      if (method === "GET") expect((await partial.body()).equals(bytes.subarray(123, 457))).toBeTruthy()
    }
    expect((await request.get(file.replace(key, "wrong"))).status()).toBe(404)
    expect((await request.get(origin + "/api/install/wrong/Reelspace.ipa")).status()).toBe(404)
    expect((await request.post(file)).status()).toBe(405)
    expect((await request.get(file, { headers: { range: "bytes=99000-" } })).status()).toBe(416)
    writeFileSync(filename, Buffer.alloc(bytes.length))
    expect((await request.head(file)).status()).toBe(503)
  } finally {
    if (server.exitCode === null && !server.signalCode) {
      const exited = once(server, "exit")
      server.kill("SIGTERM")
      await exited
    }
    rmSync(folder, { recursive: true, force: true })
  }
})
