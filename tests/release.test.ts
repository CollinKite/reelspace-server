import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createHash, randomBytes } from "node:crypto"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { installerDownload } from "../src/server/download"
import { release } from "../src/server/release"
import { Harness, check, result, update } from "./fixture"
import { alice, owner } from "./upstream"

test("the private installer validates access, signature metadata, length, content and partial downloads", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "reelspace-delivery-"))
  const env = { ...process.env }
  const secret = randomBytes(24).toString("hex")
  const origin = "https://screening.example.test"
  const bytes = Buffer.from("test build for local verification")
  const info = {
    bundleId: "org.example.Reelspace",
    version: "1.0",
    build: "4",
    minimum: "18.0",
    sdk: "iphoneos27.3",
    devices: 2,
    validUntil: "2099-01-01",
    size: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  }
  const json = join(folder, "release.json")
  const asset = join(folder, "Reelspace.ipa")
  Object.assign(process.env, { INSTALL_KEY: secret, RELEASE_DIR: folder, APP_ORIGIN: origin })
  t.after(() => {
    rmSync(folder, { recursive: true, force: true })
    for (const key of ["INSTALL_KEY", "RELEASE_DIR", "APP_ORIGIN"]) {
      if (env[key] === undefined) delete process.env[key]
      else process.env[key] = env[key]
    }
  })
  const fetchFile = (key: string, file: string, range?: string, head = false) => {
    return installerDownload(key, file, head, range)
  }
  const ipa = (range?: string) => fetchFile(secret, "Reelspace.ipa", range)
  assert.equal(release(secret), undefined)
  writeFileSync(json, JSON.stringify(info))
  writeFileSync(asset, bytes)
  const f = new Harness(t, { origin })
  const { member, admin } = await f.users()
  assert.equal(result(await f.call("installer", {}, admin)).url, "/install/" + secret)
  assert(!JSON.stringify(await f.state(admin)).includes(secret))
  await assert.rejects(f.call("installer", {}, member), check(403))
  await f.call("member", update((await f.state(member)).me, { role: "admin" }), admin)
  const secondAdmin = await f.login(alice)
  await assert.rejects(f.call("installer", {}, secondAdmin), check(403))
  const nativeOwner = await f.login(owner, undefined, "native")
  await assert.rejects(f.call("installer", {}, nativeOwner, "native"), check(403))
  await assert.rejects(
    f.api.handle("installer", {}, { ip: "127.0.0.1", channel: "web", token: admin }),
    check(401),
  )
  for (const attempt of ["incorrect", "x".repeat(48), "0".repeat(100), "😊".repeat(24)]) {
    const denied = await fetchFile(attempt, "Reelspace.ipa")
    assert.equal(denied.status, 404)
    assert.equal(await denied.text(), "")
  }
  assert.equal((await fetchFile(secret, "release.json")).status, 404)
  assert.equal((await fetchFile(secret, ".env")).status, 404)
  const manifest = await fetchFile(secret, "manifest.plist")
  assert.match(manifest.headers.get("content-type") || "", /xml/)
  const xml = await manifest.text()
  assert(xml.includes(origin + "/install/" + secret + "/Reelspace.ipa?build=4"))
  assert(xml.includes(info.bundleId))
  assert(!xml.includes(folder))
  const header = await fetchFile(secret, "Reelspace.ipa", undefined, true)
  assert.equal(header.status, 200)
  assert.equal(header.headers.get("content-length"), String(bytes.length))
  assert.match(header.headers.get("cache-control") || "", /no-store/)
  assert.equal(await header.text(), "")
  assert.deepEqual(Buffer.from(await (await ipa()).arrayBuffer()), bytes)
  for (const [range, start, end] of [
    ["bytes=0-3", 0, 4],
    ["bytes=5-", 5, bytes.length],
    ["bytes=-4", bytes.length - 4, bytes.length],
    ["bytes=1-999", 1, bytes.length],
  ] as const) {
    const response = await ipa(range)
    assert.equal(response.status, 206)
    assert.equal(
      response.headers.get("content-range"),
      "bytes " + start + "-" + (end - 1) + "/" + bytes.length,
    )
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes.subarray(start, end))
  }
  for (const range of ["bytes=4-2", "bytes=999-", "bytes=-0", "bytes=1-2,3-4", "invalid"]) {
    assert.equal((await ipa(range)).status, 416)
  }
  writeFileSync(asset, Buffer.alloc(bytes.length))
  assert.equal((await ipa()).status, 503)
  writeFileSync(asset, "truncated")
  assert.equal((await ipa()).status, 503)
  writeFileSync(json, JSON.stringify({ ...info, bundleId: "malformed</string>" }))
  assert.equal((await fetchFile(secret, "manifest.plist")).status, 404)
  writeFileSync(json, JSON.stringify(info))
  process.env.APP_ORIGIN = "http://example.test"
  assert.equal((await ipa()).status, 404)
})
