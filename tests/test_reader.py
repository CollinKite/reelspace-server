"""Exercise the read-only sidecar on a synthetic Plex catalog and a fake volume."""
import contextlib
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

from inventory import reader


class InventoryTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="reelspace-inventory-")
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()
        self.db = root / "fictional.db"
        self.movies, self.shows = root / "movies", root / "tv"
        self.movies.mkdir()
        self.shows.mkdir()
        self.movie = self.movies / "feature.mkv"
        self.movie.write_bytes(b"1"*103)
        self.episode = self.shows / "episodes.mkv"
        self.episode.write_bytes(b"2"*55)
        fake = SimpleNamespace(f_blocks=128000, f_bavail=90000, f_frsize=4096)
        volume = patch.object(reader.os, "statvfs", return_value=fake)
        volume.start()
        self.addCleanup(volume.stop)
        self.change("""
        CREATE TABLE metadata_items(id PRIMARY KEY,metadata_type,title,year,summary,added_at,parent_id,"index",deleted_at,library_section_id,guid,duration);
        CREATE TABLE media_items(id PRIMARY KEY,metadata_item_id,deleted_at);
        CREATE TABLE media_parts(id PRIMARY KEY,file,media_item_id,deleted_at);
        CREATE TABLE tags(id PRIMARY KEY,tag_type,tag);
        CREATE TABLE taggings(metadata_item_id,tag_id);
        CREATE TABLE accounts(id PRIMARY KEY,name);
        CREATE TABLE metadata_item_views(id PRIMARY KEY,account_id,guid,metadata_type,library_section_id,title,grandparent_title,parent_index,"index",viewed_at,view_type);
        CREATE TABLE metadata_item_settings(account_id,guid,view_offset,last_viewed_at,updated_at,view_count);
        INSERT INTO metadata_items VALUES
            (1,1,'A film',2024,'Fictional',1000,NULL,NULL,NULL,11,'plex://movie/old',20000),
            (2,2,'A show',2024,'Fictional',1001,NULL,NULL,NULL,12,'plex://show/old',0),
            (3,3,'Season 2',2024,NULL,1002,2,2,NULL,12,'plex://season/2',0),
            (4,4,'Episode 1',2024,NULL,1003,3,1,NULL,12,'plex://episode/1',10000),
            (5,4,'Episode 2',2024,NULL,1004,3,2,NULL,12,'plex://episode/2',10000);
        INSERT INTO media_items VALUES(11,1,NULL),(14,4,NULL),(15,5,NULL);
        INSERT INTO media_parts VALUES(21,'/private/movie/feature.mkv',11,NULL),
            (24,'/private/tv/episodes.mkv',14,NULL),(25,'/private/tv/episodes.mkv',15,NULL);
        INSERT INTO tags VALUES(31,314,'tmdb://10'),(32,314,'tmdb://20'),(33,314,'tvdb://90');
        INSERT INTO taggings VALUES(1,31),(2,32),(2,33);
        INSERT INTO accounts VALUES(10101,'Morgan@example.test'), (10102,'Morgan 2'),(10103,'Morgan');
        INSERT INTO metadata_item_views VALUES
            (51,10101,'plex://movie/old',1,11,'A film',NULL,NULL,NULL,1200,0),
            (52,10102,'plex://episode/1',4,12,'Episode 1','A show',NULL,NULL,1201,0),
            (53,99999,'plex://title/gone',1,11,'Movie no longer here',NULL,NULL,NULL,1202,1);
        INSERT INTO metadata_item_settings VALUES
            (10101,'plex://movie/old',0,1200,1200,1),
            (10103,'plex://episode/2',4900,1204,1204,0);
        """)

    def change(self,sql):
        with contextlib.closing(sqlite3.connect(self.db)) as db:
            db.executescript(sql)
            db.commit()

    def scan(self):
        return reader.scan(self.db, {"movie":("/private/movie",self.movies),"tv":("/private/tv",self.shows)})

    def test_multiple_episodes_in_one_file_are_counted_once(self):
        data=self.scan()
        self.assertEqual(data["files"],2)
        tv=next(x for x in data["items"] if x["kind"]=="tv")
        self.assertEqual((tv["tmdbId"],tv["tvdbId"]),(20,90))
        self.assertEqual(tv["seasons"],[dict(number=2,episodes=2,files=1,bytes=55,added=1004000,key=3)])
        self.assertEqual(data["free"],90000*4096)
        self.assertNotIn("Morgan",json.dumps(data))
        self.assertNotIn("/private",json.dumps(data))

    def test_viewer_labels_progress_and_history_are_isolated(self):
        before=self.db.read_bytes()
        result=reader.activity(self.db)
        self.assertEqual(before,self.db.read_bytes())
        self.assertFalse(result["truncated"])
        events=result["events"]
        self.assertEqual(len(events),4)
        self.assertEqual(len(set(e["name"] for e in events)),4)
        self.assertEqual(events[0]["percent"],49)
        self.assertEqual(events[0]["event"],"resume")
        self.assertEqual(events[0]["mediaId"],"tv-20")
        self.assertNotIn("mediaId",events[1])
        self.assertEqual(events[1]["event"],"marked")
        self.assertEqual((events[2]["season"],events[2]["episode"]),(2,1))
        self.assertEqual(events[3]["mediaId"],"movie-10")
        for private in ("@example","/private","plex://","account_id","10101","99999"):
            self.assertNotIn(private,json.dumps(events))

    def test_cross_section_play_does_not_match_a_current_movie(self):
        self.change('UPDATE metadata_item_views SET library_section_id=19 WHERE id=51;')
        watch=reader.activity(self.db)["events"][-1]
        self.assertNotIn("mediaId",watch)

    def test_unindexed_media_and_partial_copies_do_not_expose_paths(self):
        (self.movies / "Disc.iso").write_bytes(b"b"*10)
        (self.movies / ".feature.mkv.a4c3e1").write_bytes(b"1"*30)
        (self.shows / "extra.mkv").write_bytes(b"2"*60)
        data=self.scan()
        self.assertEqual(len(data["extras"]),1)
        self.assertEqual(data["extras"][0]["match"],hashlib.sha256(b"/private/movie/Disc.iso").hexdigest())
        self.assertNotIn("Disc.iso",json.dumps(data))
        self.assertEqual(data["fragments"],(self.movies / ".feature.mkv.a4c3e1").stat().st_blocks*512)
        self.assertEqual(data["unmatchedTV"],(self.shows / "extra.mkv").stat().st_blocks*512)

    def test_missing_file_blocks_sync_and_empty_roots_fail_closed(self):
        self.movie.rename(self.movies/"moved")
        self.assertEqual(self.scan()["missing"],1)
        self.episode.rename(self.shows/"moved")
        with self.assertRaises(ValueError):
            self.scan()

    def test_linked_files_and_symlinks_do_not_gain_duplicate_credit(self):
        self.episode.rename(self.shows/"old")
        os.link(self.movie,self.episode)
        data=self.scan()
        self.assertEqual(data["files"],1)
        self.assertTrue(all(t["linked"] for t in data["items"]))
        self.episode.rename(self.shows/"linked")
        self.episode.symlink_to(self.movie)
        with self.assertRaises(ValueError):
            self.scan()

    def test_history_cap_pauses_recommendations(self):
        self.change("""
        WITH RECURSIVE seq(n) AS (SELECT 100 UNION ALL SELECT n+1 FROM seq WHERE n<10100)
        INSERT INTO metadata_item_views SELECT n,10101,'plex://movie/old',1,11,'A film',NULL,NULL,NULL,n+100000,0 FROM seq;
        """)
        data=reader.activity(self.db)
        self.assertTrue(data["truncated"])
        self.assertEqual(len([e for e in data["events"] if e["event"]=="watched"]),10000)
        self.assertEqual(data["events"][0]["at"],110100000)

if __name__=="__main__":
    unittest.main()
