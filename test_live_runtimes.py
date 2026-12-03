"""Live Codex thread metadata and Antigravity process presence, without real session data."""
import json
import os
import sqlite3
import tempfile
import unittest
from contextlib import ExitStack, closing
from pathlib import Path
from unittest import mock

import agy_processes
import graph
from test_antigravity import make_db
from test_runtimes import bare_store


class LiveRuntimes(unittest.TestCase):
    now = 1_800_000_000
    sid = "01a235fe-aaaa-bbbb-cccc-123456789abc"
    agent = f"codex:{sid}"
    stub = "antigravity:pid:4242"

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.home = self.root / "codex"
        self.sessions = self.home / "sessions"
        self.sessions.mkdir(parents=True)
        self.rollout = self.sessions / f"rollout-2027-01-01T01-00-00-{self.sid}.jsonl"
        self.db = self.home / "state_5.sqlite"
        self.agy = self.root / "agy"
        patches = ExitStack()
        self.addCleanup(patches.close)
        unused = self.root / "unused"
        patches.enter_context(mock.patch.multiple(graph, CODEX_SESSIONS_DIR=self.sessions, ANTIGRAVITY_DIR=self.agy,
                                                  PROJECTS_DIR=unused, PI_SESSIONS_DIR=unused, ROSTER_DIR=unused,
                                                  FEED_DIR=unused, DSH_DIR=unused))
        self.clock = patches.enter_context(mock.patch.object(graph.time, "time", return_value=self.now))
        self.processes = patches.enter_context(mock.patch.object(graph, "agy_processes", return_value=()))
        self.store = bare_store()

    def refresh(self):
        self.store.refresh()
        return self.store.snapshot()["nodes"]

    def write_rollout(self, age):
        self.rollout.write_text("\n".join(json.dumps(row) for row in [
            {"type": "session_meta", "payload": {"id": self.sid, "cwd": str(self.root / "rollout-project")}},
            {"type": "response_item", "payload": {"type": "message", "content": "SYNTHETIC-PRIVATE"}},
            {"type": "response_item", "payload": {"type": "function_call", "name": "shell_command",
                                                   "arguments": "{}", "call_id": "one"}},
        ]), encoding="utf-8")
        os.utime(self.rollout, (self.now - age,) * 2)

    def write_threads(self, updated, rollout=None, sid=None, db=None):
        with closing(sqlite3.connect(db or self.db)) as con, con:
            con.execute("""create table if not exists threads (
                          id text primary key, rollout_path text, created_at integer, updated_at integer,
                          source text, model_provider text, cwd text, title text, private_message text)""")
            con.execute("insert or replace into threads values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                        (sid or self.sid, str(rollout or self.rollout), updated - 60, updated, "vscode",
                         "openai", str(self.root / "row-project"), "Synthetic title", "SYNTHETIC-PRIVATE"))

    def test_old_rollout_uses_recent_thread_and_ages_without_file_write(self):
        self.write_rollout(graph.GRAPH_WINDOW_S + 60)
        self.assertNotIn(self.agent, self.refresh())
        self.write_threads(self.now - 10)
        nodes = self.refresh()
        self.assertEqual([n for n in nodes if n.startswith("codex:")], [self.agent])
        self.assertEqual([slot for slot in self.store._files if slot[0] == "codex"], [("codex", self.sid)])
        self.assertTrue(nodes[self.agent]["open"])
        self.assertEqual(nodes[self.agent]["mtime"], self.now - 10)
        self.assertIn("rollout-project", nodes[self.agent]["cwd"])
        self.assertTrue(self.store.snapshot()["edges"])
        self.assertNotIn("SYNTHETIC-PRIVATE", json.dumps(self.store.snapshot()))
        self.clock.return_value = self.now + graph.CODEX_ACTIVE_S
        self.assertFalse(self.refresh()[self.agent]["open"])
        self.clock.return_value = self.now + graph.GRAPH_WINDOW_S
        self.assertNotIn(self.agent, self.refresh())

    def test_newer_rollout_mtime_wins_over_thread_and_moved_path(self):
        self.write_rollout(20)
        self.write_threads(self.now - graph.GRAPH_WINDOW_S - 60, rollout=self.root / "old.jsonl")
        node = self.refresh()[self.agent]
        self.assertTrue(node["open"])
        self.assertEqual(node["mtime"], self.now - 20)

    def test_missing_rollout_uses_row_without_probing_row_path(self):
        external = self.root / "not-under-sessions.jsonl"
        external.write_text("SYNTHETIC-PRIVATE", encoding="utf-8")
        self.write_threads(self.now - 50, rollout=external)
        self.write_threads(self.now - 55, sid="second-missing-thread")
        real_open, real_stat, real_lstat = Path.open, os.stat, os.lstat

        probed = []

        def exclude_external(fn):
            def check(path, *args, **kwargs):
                if path in (external, str(external)):
                    probed.append(path)
                    raise AssertionError("rollout path from SQLite was accessed")
                return fn(path, *args, **kwargs)
            return check

        with mock.patch.object(Path, "open", exclude_external(real_open)), \
                mock.patch("os.stat", exclude_external(real_stat)), mock.patch("os.lstat", exclude_external(real_lstat)), \
                mock.patch.object(graph, "_codex_threads", wraps=graph._codex_threads) as read:
            nodes = self.refresh()
        read.assert_called_once_with(self.home)
        self.assertEqual(probed, [])
        self.assertIn("codex:second-missing-thread", nodes)
        node = nodes[self.agent]
        self.assertEqual((node["title"], node["label"], node["cwd"], node["model"]),
                         ("Synthetic title", "Synthetic title", str(self.root / "row-project"), "openai"))
        self.assertTrue(node["open"])
        self.assertEqual(node["mtime"], self.now - 50)
        self.assertEqual(self.store.snapshot()["edges"], [])
        self.assertNotIn("SYNTHETIC-PRIVATE", json.dumps(nodes))

    def test_unreadable_rollout_falls_back_to_row(self):
        self.write_rollout(3)
        self.write_threads(self.now - 5)
        with mock.patch.object(Path, "open", side_effect=PermissionError):
            node = self.refresh()[self.agent]
        self.assertEqual(node["label"], "Synthetic title")
        self.assertEqual(node["mtime"], self.now - 3)
        self.assertTrue(node["open"])

    def test_missing_old_schema_and_locked_databases_keep_rollout_only_behavior(self):
        self.write_rollout(graph.ACTIVE_S + 1)
        expected = self.refresh()[self.agent]
        self.assertFalse(expected["open"])  # rollout-only has no current turn
        self.assertFalse(self.db.exists())
        with closing(sqlite3.connect(self.db)) as con, con:
            con.execute("create table old (id text)")  # missing threads
        self.assertEqual(self.refresh()[self.agent], expected)
        with closing(sqlite3.connect(self.db)) as con, con:
            con.execute("create table threads (id text, updated_at integer)")
            con.execute("insert into threads values (?, ?)", (self.sid, self.now))
        self.assertEqual(self.refresh()[self.agent], expected)
        self.db.unlink()
        self.write_threads(self.now)
        self.assertTrue(self.refresh()[self.agent]["open"])
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute("begin exclusive")
            with mock.patch.object(sqlite3, "connect", wraps=sqlite3.connect) as connect:
                self.assertEqual(self.refresh()[self.agent], expected)
            args, kwargs = connect.call_args
            self.assertTrue(args[0].startswith("file:"))
            self.assertTrue(args[0].endswith("?mode=ro"))
            self.assertEqual(kwargs, {"uri": True, "timeout": 0})
        self.assertTrue(self.refresh()[self.agent]["open"])

    def test_sqlite_newest_wal_and_column_allowlist(self):
        older = self.home / "state_99.sqlite"
        self.write_threads(self.now, sid="ignored", db=older)
        os.utime(older, (self.now - 100,) * 2)
        self.write_threads(self.now - 300)
        with closing(sqlite3.connect(self.db)) as writer:
            writer.execute("pragma journal_mode=wal")
            writer.execute("update threads set updated_at=?", (self.now - 1,))
            writer.commit()
            os.utime(self.db, (self.now,) * 2)
            real_ro = graph._sqlite_ro
            columns = {"id", "rollout_path", "created_at", "updated_at", "source", "model_provider", "cwd", "title"}

            def restricted(*args, **kwargs):
                con = real_ro(*args, **kwargs)
                con.set_authorizer(lambda action, table, column, *_: sqlite3.SQLITE_DENY
                                   if action == sqlite3.SQLITE_READ and table == "threads" and column not in columns
                                   else sqlite3.SQLITE_OK)
                return con

            with mock.patch.object(graph, "_sqlite_ro", restricted):
                nodes = self.refresh()
        self.assertEqual(set(nodes), {self.agent})
        self.assertEqual(nodes[self.agent]["mtime"], self.now - 1)

    def test_agy_stub_appears_once_and_is_dropped_on_exit(self):
        started = self.now - graph.GRAPH_WINDOW_S - 10
        self.processes.return_value = [(4242, started)]
        for _ in range(2):
            nodes = self.refresh()
            self.assertEqual(set(nodes), {self.stub})
            self.assertEqual(nodes[self.stub]["label"], "Antigravity · no conversation yet")
            self.assertTrue(nodes[self.stub]["open"])
            self.assertEqual(nodes[self.stub]["mtime"], started)
        self.processes.return_value = []
        self.assertNotIn(self.stub, self.refresh())

    def test_agy_yields_to_newer_conversation_including_wal_writes(self):
        self.processes.return_value = [(4242, self.now - 60), (4243, self.now - 15)]
        conversations = self.agy / "conversations"
        conversations.mkdir(parents=True)
        db = conversations / "example.db"
        make_db(db, [])
        os.utime(db, (self.now - 100,) * 2)
        self.assertIn(self.stub, self.refresh())
        with closing(sqlite3.connect(db)) as writer:
            writer.execute("pragma journal_mode=wal")
            writer.execute("insert into steps values (0, 0, 0, null)")
            writer.commit()
            os.utime(db, (self.now - 100,) * 2)
            os.utime(db.with_name(db.name + "-wal"), (self.now - 30,) * 2)
            nodes = self.refresh()
            self.assertNotIn(self.stub, nodes)
            self.assertIn("antigravity:example", nodes)
            self.assertIn("antigravity:pid:4243", nodes)
            self.clock.return_value = self.now + graph.GRAPH_WINDOW_S
            self.assertNotIn(self.stub, self.refresh())  # expiration doesn't resurrect the stub


class AgyPolling(unittest.TestCase):
    def test_process_probe_is_cached_for_fifteen_seconds(self):
        with mock.patch.object(agy_processes.os, "name", "nt"), \
                mock.patch.multiple(agy_processes, _next_poll=0.0, _cached=()), \
                mock.patch.object(agy_processes.time, "monotonic", return_value=10) as clock, \
                mock.patch.object(agy_processes, "_windows_agy_processes", side_effect=[[(42, 999)], []]) as probe:
            self.assertEqual(agy_processes.agy_processes(), ((42, 999),))
            clock.return_value = 24.999
            self.assertEqual(agy_processes.agy_processes(), ((42, 999),))
            probe.assert_called_once()
            clock.return_value = 25
            self.assertEqual(agy_processes.agy_processes(), ())
            self.assertEqual(probe.call_count, 2)

    def test_non_windows_does_not_probe(self):
        with mock.patch.object(agy_processes.os, "name", "posix"), \
                mock.patch.object(agy_processes, "_windows_agy_processes") as probe:
            self.assertEqual(agy_processes.agy_processes(), ())
            probe.assert_not_called()
