import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from start import valid_origin


class DeliveryTest(unittest.TestCase):
    def test_public_origin(self):
        for origin in (
            "https://learn.example.com", "https://learn.example.com:8443",
            "http://localhost:18749", "http://127.0.0.1:18749",
        ):
            with self.subTest(origin=origin):
                self.assertTrue(valid_origin(origin))
        for origin in ("", "http://learn.example.com", "https://learn.example.com/study"):
            with self.subTest(origin=origin):
                self.assertFalse(valid_origin(origin))

    def test_offline_round_trip(self):
        with tempfile.TemporaryDirectory() as temporary:
            base = Path(temporary)
            source = base / "source"
            restored = base / "restored"
            source.mkdir()
            restored.mkdir()
            (source / "uploads").mkdir()
            (source / "uploads" / "练习.txt").write_bytes(b"synthetic lesson\n")
            (source / "uploads" / "empty").mkdir()
            with closing(sqlite3.connect(source / "test.sqlite")) as conn, conn:
                conn.execute("PRAGMA journal_mode=WAL")
                conn.execute("CREATE TABLE lessons (title TEXT)")
                conn.execute("INSERT INTO lessons VALUES ('synthetic')")

            archive = self.run_archive("backup", source).stdout
            self.assertEqual(self.run_archive("restore", restored, archive).returncode, 0)
            self.assertEqual((restored / "uploads" / "练习.txt").read_bytes(), b"synthetic lesson\n")
            self.assertTrue((restored / "uploads" / "empty").is_dir())
            with closing(sqlite3.connect(restored / "test.sqlite")) as conn:
                self.assertEqual(conn.execute("PRAGMA integrity_check").fetchone(), ("ok",))
                self.assertEqual(conn.execute("SELECT title FROM lessons").fetchall(), [("synthetic",)])
            self.assertNotEqual(self.run_archive("restore", restored, archive, check=False).returncode, 0)

    @staticmethod
    def run_archive(action, root, payload=None, *, check=True):
        return subprocess.run(
            [sys.executable, str(Path(__file__).with_name("state_archive.py")), action],
            input=payload,
            capture_output=True,
            check=check,
            env={**os.environ, "VOCAB_HOST_ROOT": str(root)},
        )


if __name__ == "__main__":
    unittest.main()
