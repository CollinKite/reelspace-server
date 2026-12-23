"""Read-only Plex file inventory. Only the Reelspace container can reach this process."""

import json
import hashlib
import os
import pathlib
import re
import sqlite3
import stat
from contextlib import closing
from http.server import BaseHTTPRequestHandler, HTTPServer

DATABASE = pathlib.Path("/plex/com.plexapp.plugins.library.db")

# The database may be using WAL. Read the live DB through SQLite's read-only
# interface with the WAL and shared memory visible. Never use immutable=1 here.
PARTS = """
SELECT p.id, p.file, md.metadata_type AS kind, md.id AS metadata,
       md."index" AS episode, season."index" AS season, season.id AS season_key,
       coalesce(md.added_at,0) AS added,
       CASE WHEN md.metadata_type = 4 THEN series.id ELSE md.id END AS primary_id
FROM media_parts p
JOIN media_items m ON m.id=p.media_item_id
JOIN metadata_items md ON md.id=m.metadata_item_id
LEFT JOIN metadata_items season ON season.id=md.parent_id
LEFT JOIN metadata_items series ON series.id=season.parent_id
WHERE p.deleted_at IS NULL AND m.deleted_at IS NULL AND md.deleted_at IS NULL
  AND md.metadata_type IN (1,4)
  AND (md.metadata_type=1 OR (season.deleted_at IS NULL AND series.deleted_at IS NULL))
ORDER BY primary_id, season, episode, p.id
"""

TITLES = """
SELECT md.id, md.title, md.year, md.summary, md.added_at, t.tag
FROM metadata_items md
LEFT JOIN taggings g ON g.metadata_item_id=md.id
LEFT JOIN tags t ON t.id=g.tag_id AND t.tag_type=314
WHERE md.deleted_at IS NULL AND md.metadata_type IN (1,2)
"""


def metadata(db_file):
    titles = {}
    with closing(sqlite3.connect(db_file.as_uri() + "?mode=ro", uri=True, timeout=3)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        for row in db.execute(TITLES):
            key = row["id"]
            if key not in titles:
                titles[key] = dict(
                    key=key, title=(row["title"] or "Untitled")[:210],
                    year=row["year"] or 0, synopsis=(row["summary"] or "")[:2500],
                    added=int(row["added_at"] or 0) * 1000,
                )
            match = re.fullmatch(r"(tmdb|tvdb)://([1-9]\d{0,9})", row["tag"] or "")
            if match:
                titles[key][match[1] + "Id"] = int(match[2])
        rows = db.execute(PARTS).fetchall()
        db.rollback()
    return titles, rows



def activity(db_file):
    """Read play history only when requested. Never include account IDs or media paths."""
    with closing(sqlite3.connect(db_file.as_uri() + "?mode=ro", uri=True, timeout=3)) as db:
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA query_only=ON")
        db.execute("BEGIN")
        # A guid is stable when Plex replaces the database row for a file.
        # Exclude duplicate GUIDs and unmapped sections from automatic matches.
        lookup = {}
        parents = {}
        for row in db.execute("""
            SELECT md.guid, md.title, md.metadata_type AS kind, md."index" AS episode,
                md.library_section_id AS section, s."index" AS season, t.title AS series,
                md.duration, coalesce(t.id,md.id) AS parent, tags.tag
            FROM metadata_items md
            LEFT JOIN metadata_items s ON s.id=md.parent_id AND md.metadata_type=4
            LEFT JOIN metadata_items t ON t.id=s.parent_id
            LEFT JOIN taggings ON taggings.metadata_item_id=coalesce(t.id,md.id)
            LEFT JOIN tags ON tags.id=taggings.tag_id AND tags.tag_type=314
            WHERE md.deleted_at IS NULL AND md.metadata_type IN (1,4)
              AND md.guid IS NOT NULL AND (md.metadata_type=1 OR t.id IS NOT NULL)
        """):
            match = re.fullmatch(r"tmdb://([1-9]\d{0,9})", row["tag"] or "")
            if match:
                parents[row["parent"]] = match[1]
            key = row["guid"]
            if key in lookup and (not lookup[key] or lookup[key]["parent"] != row["parent"]):
                lookup[key] = None
            else:
                lookup[key] = row
        labels = {}
        used = set()
        for account in db.execute("SELECT id, name FROM accounts ORDER BY id"):
            raw = " ".join((account["name"] or "").split()).split("@")[0][:72]
            label = raw if raw and raw.lower() not in ("local","local user") else "Local viewer"
            base, suffix = label, 2
            while label in used:
                label = base + " " + str(suffix)
                suffix += 1
            labels[account["id"]] = label
            used.add(label)
        def event(data, row, title, season, episode, at, action, kind):
            who = data["account_id"]
            if who not in labels:
                suffix = len(labels) + 1
                while "Past viewer " + str(suffix) in used:
                    suffix += 1
                labels[who] = "Past viewer " + str(suffix)
                used.add(labels[who])
            item = dict(name=labels[who], at=max(0,int(at or 0))*1000, kind=kind,
                        title=(title or "Unknown title")[:210], event=action)
            if kind == "tv":
                if season is not None:
                    item["season"] = max(0,int(season))
                if episode is not None:
                    item["episode"] = max(0,int(episode))
            if row:
                parent = row["parent"]
                item["mediaId"] = kind+"-"+parents[parent] if parent in parents else "plex-"+str(parent)
            return item
        recent = {}
        events = []
        # Explicit history includes titles that have already left the drive.
        for v in db.execute("""
            SELECT account_id, guid, metadata_type, library_section_id, title, grandparent_title,
                   parent_index, "index" AS episode, viewed_at, view_type
            FROM metadata_item_views
            WHERE metadata_type IN (1,4) AND viewed_at>0
            ORDER BY viewed_at DESC, id DESC LIMIT 10001
        """):
            row = lookup.get(v["guid"])
            if row and (row["kind"] != v["metadata_type"] or row["section"] != v["library_section_id"]):
                row = None
            movie = v["metadata_type"] == 1
            recent.setdefault((v["account_id"],v["guid"]),v["viewed_at"])
            events.append(event(v, row, v["title"] if movie else v["grandparent_title"],
                                row["season"] if row else v["parent_index"],
                                row["episode"] if row else v["episode"], v["viewed_at"],
                                "watched" if v["view_type"] == 0 else "marked", "movie" if movie else "tv"))
        truncated = len(events) > 10000
        events = events[:10000]
        for v in db.execute("""
            SELECT account_id, guid, view_offset, last_viewed_at, updated_at, view_count
            FROM metadata_item_settings
            WHERE view_offset>0 OR (view_count>0 AND last_viewed_at>0)
        """):
            row = lookup.get(v["guid"])
            if row is None:
                continue
            offset = int(v["view_offset"] or 0)
            at = int(v["last_viewed_at"] or 0)
            if not offset and recent.get((v["account_id"],v["guid"]),0) >= at:
                continue
            movie = row["kind"] == 1
            record = event(v,row,row["title"] if movie else row["series"],row["season"],row["episode"],
                           at or v["updated_at"],"resume" if offset else "marked", "movie" if movie else "tv")
            if offset and row["duration"] and row["duration"]>0:
                record["percent"] = max(1,min(99,round(100*offset/row["duration"])))
            events.append(record)
        db.rollback()
    return dict(version=1,truncated=truncated,events=sorted(events,key=lambda e:-e["at"]))

def extra_movies(root, prefix, files):
    """Measure unindexed videos without returning names or paths."""
    unindexed = []
    fragments = 0
    recognized = {".iso", ".img", ".mkv", ".avi", ".mp4", ".m4v", ".mov", ".m2ts", ".webm", ".mpg", ".ts"}
    seen = set(files)
    def fail(error):
        raise error
    for directory, subdirs, names in os.walk(root, followlinks=False, onerror=fail):
        subdirs[:] = [name for name in subdirs if not name.startswith(".")]
        for name in names:
            candidate = pathlib.Path(directory) / name
            if name.startswith("."):
                # Only report likely incomplete copies alongside a larger original.
                if re.fullmatch(r"\.[a-zA-Z0-9]{6}", candidate.suffix):
                    original = candidate.with_name(candidate.stem[1:])
                    if original.suffix.lower() in recognized and not original.is_symlink() and original.is_file():
                        info = candidate.stat(follow_symlinks=False)
                        if stat.S_ISREG(info.st_mode) and info.st_size < original.stat().st_size:
                            fragments += info.st_blocks * 512
                continue
            extension = candidate.suffix.lower()
            if extension not in recognized:
                continue
            info = candidate.stat(follow_symlinks=False)
            key = (info.st_dev, info.st_ino)
            if key in seen or info.st_dev != root.stat().st_dev or not stat.S_ISREG(info.st_mode) or info.st_size <= 0:
                continue
            seen.add(key)
            source = prefix / candidate.relative_to(root)
            unindexed.append(dict(
                match=hashlib.sha256(os.fsencode(source)).hexdigest(),
                bytes=info.st_size, allocated=info.st_blocks * 512, format=extension[1:].upper(),
            ))
    return unindexed, fragments


def scan(db_file, roots):
    """Measure a single filesystem. Every root must be mounted and readable."""
    source = {k: pathlib.Path(pair[0]) for k, pair in roots.items()}
    local = {k: pathlib.Path(pair[1]).resolve(strict=True) for k, pair in roots.items()}
    if any(not p.is_dir() or not os.access(p, os.R_OK | os.X_OK) for p in local.values()):
        raise ValueError("Unavailable media root")
    volumes = {p.stat().st_dev for p in local.values()}
    if len(volumes) != 1:
        raise ValueError("Configure the movie and TV roots on one volume")
    titles, rows = metadata(db_file)
    files, output, episodes = {}, {}, {}
    allocated = 0
    missing = 0
    for row in rows:
        kind = "movie" if row["kind"] == 1 else "tv"
        if row["primary_id"] not in titles:
            raise ValueError("Unresolved Plex parent")
        title = titles[row["primary_id"]]
        path = pathlib.Path(row["file"])
        # Only the configured roots are mounted. A second library is never
        # accidentally included in a different volume's storage calculation.
        if not path.is_absolute() or ".." in path.parts:
            raise ValueError("Invalid media path")
        if not path.is_relative_to(source[kind]):
            raise ValueError("Unmapped Plex library")
        mapped = local[kind] / path.relative_to(source[kind])
        try:
            if not mapped.resolve(strict=True).is_relative_to(local[kind]):
                raise ValueError("Invalid file reference")
            info = mapped.stat(follow_symlinks=False)
        except FileNotFoundError:
            missing += 1
            continue
        if not stat.S_ISREG(info.st_mode) or info.st_dev not in volumes:
            raise ValueError("Media file is outside the configured volume")
        if info.st_size <= 0:
            missing += 1
            continue
        identity = (info.st_dev, info.st_ino)
        group = (kind, title.get("tmdbId", -title["key"]))
        sn = int(row["season"] or 0) if kind == "tv" else 0
        if group not in output:
            output[group] = dict(**title, kind=kind, bytes=0, files=0, seasons={})
        item = output[group]
        item["added"] = max(item["added"], int(row["added"] or 0) * 1000)
        if kind == "tv":
            episodes.setdefault((group, sn), set()).add(row["episode"] if row["episode"] is not None else -row["metadata"])
            season = item["seasons"].setdefault(sn, dict(number=sn, bytes=0, episodes=0, files=0))
            season["episodes"] = len(episodes[group, sn])
            season["added"] = max(season.get("added",0),int(row["added"] or 0)*1000)
            if row["season_key"]:
                season["key"] = row["season_key"]
        # Several Plex metadata rows can describe the same media part. Count
        # the inode once while retaining all season/episode associations.
        if identity in files:
            if files[identity] != (group, sn):
                item["linked"] = True
                output[files[identity][0]]["linked"] = True
            continue
        files[identity] = (group, sn)
        allocated += info.st_blocks * 512
        item["bytes"] += info.st_size
        item["files"] += 1
        if kind == "tv":
            season["bytes"] += info.st_size
            season["files"] += 1
    for item in output.values():
        item["seasons"] = sorted(item["seasons"].values(), key=lambda s: s["number"])
    extras, fragments = extra_movies(local["movie"], source["movie"], files)
    tv_extras, tv_fragments = extra_movies(local["tv"], source["tv"], files)
    stats = os.statvfs(local["movie"])
    if rows and not files:
        raise ValueError("Media mount appears empty")
    return dict(
        version=1, total=stats.f_blocks * stats.f_frsize,
        free=stats.f_bavail * stats.f_frsize, allocated=allocated,
        files=len(files), missing=missing, items=list(output.values()),
        extras=extras, fragments=fragments+tv_fragments, unmatchedTV=sum(v["allocated"] for v in tv_extras),
    )


def snapshot():
    return scan(DATABASE, {
        "movie": (os.environ["MOVIE_PREFIX"], "/movies"),
        "tv": (os.environ["TV_PREFIX"], "/shows"),
    })


class Reader(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path not in ("/v1/inventory", "/v1/activity"):
            return self.send_error(404)
        try:
            result = activity(DATABASE) if self.path == "/v1/activity" else snapshot()
            data = json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        except (OSError, sqlite3.Error, ValueError, RuntimeError, TypeError, KeyError) as error:
            # Never log or return paths, library contents, SQL or account information.
            print("Plex inventory unavailable", type(error).__name__, flush=True)
            return self.send_error(503)
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    HTTPServer(("0.0.0.0", 4180), Reader).serve_forever()
