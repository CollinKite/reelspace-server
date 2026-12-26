// Run manually on the host or inside the web container. Never copy the main
// database file by itself while the WAL is active.
import { backup, DatabaseSync } from "node:sqlite"
import { purgeCatalog } from "../src/server/catalog-retention.ts"
import { mkdirSync, mkdtempSync, chmodSync, renameSync, rmSync } from "node:fs"
import { dirname, resolve, join } from "node:path"

process.umask(0o077)
const file = resolve(process.env.DATABASE_PATH || "data/reelspace.sqlite")
const output = resolve(process.argv[2] || join(dirname(file), "backups"))
const source = new DatabaseSync(file, { readOnly: true })
try {
  if (!source.prepare("SELECT 1 FROM rooms WHERE id=?").get("live"))
    throw new Error("Select a Reelspace live database.")
  mkdirSync(output, { recursive: true, mode: 0o700 })
  const stamp = new Date().toISOString().replaceAll(":", "-")
  const folder = mkdtempSync(join(output, stamp + "-"))
  const staging = join(folder, "incomplete.sqlite")
  const target = join(folder, "reelspace.sqlite")
  try {
    await backup(source, staging)
    chmodSync(staging, 0o600)
    const copy = new DatabaseSync(staging)
    try {
      // A restore must never reopen old sessions or outstanding invitations.
      copy.exec(
        "PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; BEGIN IMMEDIATE; DELETE FROM sessions; DELETE FROM pins; DELETE FROM invites; DELETE FROM limits;",
      )
      purgeCatalog(copy, Date.now(), true)
      copy.exec("COMMIT; VACUUM;")
      const result = copy.prepare("PRAGMA integrity_check").get()
      if (result?.integrity_check !== "ok" || copy.prepare("PRAGMA foreign_key_check").get())
        throw new Error("Backup verification failed.")
    } finally {
      copy.close()
    }
    renameSync(staging, target)
  } catch (error) {
    // This directory was created for this attempt. A failed scrub may have
    // left credentials and expired catalog fields in the unfinished snapshot.
    rmSync(folder, { recursive: true, force: true })
    throw error
  }
  console.log(target)
} finally {
  source.close()
}
