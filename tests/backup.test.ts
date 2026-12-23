import assert from "node:assert/strict"
import test from "node:test"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, statSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { Harness, grant, check, result } from "./fixture"
import { alice, bob } from "./upstream"

test("online backup restores allocations and claims without reviving sessions, PINs or invitation links", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "reelspace-backup-"))
  const original = new Harness(t, { db: join(folder, "original.sqlite") })
  const { member, admin } = await original.users()
  const item = await original.request(member)
  const { code } = result(await original.call("invite", { email: bob.email, ...grant }, admin))
  const { challenge } = await original.start(bob, code)
  const backup = execFileSync(process.execPath, ["scripts/backup.mjs"], {
    encoding: "utf-8",
    env: { ...process.env, DATABASE_PATH: original.api.config.db },
  }).trim()
  const restored = new Harness(t, { db: backup })
  assert.equal(statSync(backup).mode & 0o777, 0o600)
  await assert.rejects(restored.state(member), check(401))
  await assert.rejects(restored.state(admin), check(401))
  assert.equal(restored.api.store.one("SELECT count(*) AS n FROM pins")?.n, 0)
  await assert.rejects(restored.start(bob, code), check("expired"))
  const user = await restored.login(alice)
  const view = await restored.state(user)
  assert.equal(view.entries[0].id, item.id)
  assert.equal(view.me.reserved, item.estimate)
  await assert.rejects(restored.request(user), check("duplicate"))
  await restored.decide(user, item.id, "cancel")
  assert.equal((await restored.state(user)).me.reserved, 0)
  assert.equal((await original.state(member)).me.reserved, item.estimate)
  assert.equal((await original.state(admin)).invites?.length, 1)
  assert(original.api.store.getPin(challenge))
  t.after(() => rmSync(folder, { force: true, recursive: true }))
})
