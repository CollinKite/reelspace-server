import type { DatabaseSync } from "node:sqlite"
import type { Media } from "../lib/model"

// An activity line can retain a title for another 90 days. Stop reusing
// catalog fields after 60 so even that last copy is under six months.
const catalogLifetime = 60 * 86_400_000

function current(at: number | undefined, now: number) {
  return at != null && Number.isSafeInteger(at) && at > 0 && at <= now && at > now - catalogLifetime
}

function withoutCatalog(m: Media): Media {
  // The identifier is the member's selection and keys season claims, not a
  // display title. Never synthesize an approval, owner or new quota from it.
  return {
    id: m.id,
    kind: m.kind,
    title: (m.kind === "tv" ? "Show #" : "Movie #") + m.id.split("-")[1],
    year: 0,
    synopsis: "",
    genres: [],
    catalogMissing: true,
  }
}

export function purgeCatalog(db: DatabaseSync, now: number, backup = false) {
  if (backup) {
    // A snapshot may be offline indefinitely. Keep the event and its
    // participants but omit display labels that can refer to catalog titles.
    db.exec(`UPDATE events SET detail='Media request' WHERE room='live' AND
      (action IN ('Requested','Requested again','Auto-approval needs review','Cancelled','Declined',
       'Kept in storage','Moved to shared storage','Confirmed removal','Approved','Automatically approved',
       'Sent to library','Delivery needs review','Removal confirmed','Storage updated','Library updated')
       OR action LIKE 'Requested removal%')`)
  }
  // Clean inventory first. An old saved or requested title can be rebuilt
  // from an independent Plex entry, but its old poster must not follow it.
  // Portable backups can predate library indexing. Re-export them without
  // adding a new schema or changing the original database.
  const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
  const local = exists.get("inventory")
    ? db.prepare("SELECT data FROM inventory WHERE room='live' AND media=?")
    : undefined
  let changed = 0
  for (const table of ["inventory", "holdings", "removed_media", "saved", "requests"]) {
    if (backup && !exists.get(table)) continue
    const saved = table === "saved"
    const where = saved ? "person IN (SELECT id FROM members WHERE room='live')" : "room='live'"
    const update = db.prepare("UPDATE " + table + " SET data=? WHERE rowid=?")
    for (const row of db.prepare("SELECT rowid,data FROM " + table + " WHERE " + where).all()) {
      const data = JSON.parse(String(row.data))
      const media: Media = saved ? data : data.media
      if (!media) continue
      const catalogID = /^(movie|tv)-[1-9]\d*$/.test(media.id)
      const remote =
        (saved || table === "requests") && !media.localMetadata && data.origin !== "plex" && catalogID
      let clean: Media
      if (remote) {
        if (!backup && current(media.catalogFetchedAt, now)) continue
        const copy = local?.get(media.id)
        const known: Media | undefined = copy && JSON.parse(String(copy.data)).media
        clean =
          known?.id === media.id && known.kind === media.kind
            ? { ...known, localMetadata: true }
            : withoutCatalog(media)
      } else {
        // Titles, file sizes and viewing information from the operator's
        // library survive independently of any TMDB artwork.
        if ((!media.poster && !media.backdrop) || (!backup && current(media.artworkFetchedAt, now))) continue
        clean = {
          ...media,
          poster: undefined,
          backdrop: undefined,
          artworkFetchedAt: undefined,
          catalogMissing: catalogID ? "artwork" : undefined,
        }
      }
      const value = JSON.stringify(saved ? clean : { ...data, media: clean })
      if (value === row.data) continue
      update.run(value, row.rowid)
      changed++
    }
  }
  return changed
}
