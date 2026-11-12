"""Check-log browser (checks.py and the /api/checks routes). Run with: python -m unittest test_checks -v

Every row here is synthetic. make_fixture() also builds the folder for a manual run:
  python -c "import pathlib, test_checks; test_checks.make_fixture(pathlib.Path(r'<tmp>/checks'))"
"""
import http.client
import json
import os
import random
import re
import tempfile
import threading
import time
import unittest
from datetime import datetime, timedelta
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import checks

STATES = ["running. Step {n} of 9.", "done. All tests passed.", "paused at your request", "needs you: approve step {n}",
          "{{STATE}}"]


def make_fixture(root, days=14, seed=7, now=None):
    """A synthetic check log: scan hourly, codex and guard every 10 minutes for `days` days up to `now`; codex
    rows carry a state that cycles through all five classes; a few majors and smalls; runs of identical quiet guard
    rows; one row of 40 lines; one row naming an 8-hex token; a changelog of two entries and one digest."""
    root = Path(root)
    now = (now or datetime.now()).replace(second=0, microsecond=0)
    rng = random.Random(seed)
    start = (now - timedelta(days=days)).replace(minute=0)
    rows, t, i = [], start, 0
    while t <= now:
        clock = t.strftime("%H:%M")
        if t.minute == 0:
            small = 1 if rng.random() < 0.3 else 0
            rows.append({"ts": t.strftime("%Y-%m-%dT%H:%M"), "kind": "scan", "tally": f"0 major, {small} small",
                         "major": 0, "small": small, "state": None,
                         "lines": [f"Scanner check {clock} - 0 major, {small} small", "Agents: 2 active, 3 idle",
                                   "No change."]})
        if t.minute % 10 == 0:
            major = 1 if rng.random() < 0.02 else 0
            small = 1 if not major and rng.random() < 0.08 else 0
            state = STATES[(i // 3) % len(STATES)].format(n=i % 9 + 1) if t.minute % 30 == 0 else None
            lines = [f"Codex check {clock} - {major} major, {small} small", "no new calls"]
            if state:
                lines.append(f"State: {state}")
            if i == 40:
                lines = [f"Codex check {clock} - 0 major, 0 small"] + [f"detail line {k}" for k in range(39)]
            if i == 41:
                lines.append("session 1a2b3c4d is waiting")
            rows.append({"ts": t.strftime("%Y-%m-%dT%H:%M"), "kind": "codex", "tally": f"{major} major, {small} small",
                         "major": major, "small": small, "state": state, "lines": lines})
            gmajor = 1 if rng.random() < 0.01 else 0
            rows.append({"ts": t.strftime("%Y-%m-%dT%H:%M"), "kind": "guard",
                         "tally": f"{gmajor} major" if gmajor else "0 problems", "major": gmajor, "small": 0,
                         "state": None, "lines": [f"Guard check {clock} - " + ("1 major" if gmajor else "0 problems")]})
            i += 1
        t += timedelta(minutes=10)
    root.mkdir(parents=True, exist_ok=True)
    by_month = {}
    for r in rows:
        by_month.setdefault(r["ts"][:7], []).append(json.dumps(r, ensure_ascii=False))
    for stem, lines in by_month.items():
        (root / f"{stem}.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")
    (root / "CHANGELOG.md").write_text("# Changelog\n\n## 2026-01-02 10:00\n- First format.\n\n"
                                       "## 2026-01-10 18:38\n- Added states.\n- Row fields: ts, kind.\n",
                                       encoding="utf-8")
    (root / "digest").mkdir(exist_ok=True)
    (root / "digest" / f"{now.date().isoformat()}.md").write_text(f"# Checks {now.date()}\n\nAll quiet.\n",
                                                                  encoding="utf-8")
    return rows


def ref_find(rows, now, kind=None, since=None, until=None, grep=None, major=False, limit=None):
    """The log tool's own selection rules (checklog.py find), restated here as the reference."""
    def when(s, end=False):
        if not s:
            return None
        m = re.fullmatch(r"(\d+)([hd])", s)
        if m:
            n = int(m.group(1))
            return now - (timedelta(hours=n) if m.group(2) == "h" else timedelta(days=n))
        t = datetime.fromisoformat(s)
        return t + timedelta(days=1) if end and len(s) == 10 else t
    lo, hi = when(since), when(until, True)
    rx = re.compile(grep, re.I) if grep else None
    hits = []
    for r in rows:
        t = datetime.fromisoformat(r["ts"])
        if (lo and t < lo) or (hi and t >= hi):
            continue
        if kind == "ds":
            if not r.get("state"):
                continue
        elif kind and r["kind"] != kind:
            continue
        if major and not r["major"]:
            continue
        if rx and not rx.search("\n".join(r["lines"])):
            continue
        hits.append(r)
    return hits[-limit:] if limit else hits


NOW = datetime(2026, 1, 15, 9, 30)


class Base(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.root = self.dir / "checks"

    def store(self, root=None):
        return checks.Store(root or self.root)

    def write(self, stem, rows, root=None):
        root = root or self.root
        root.mkdir(parents=True, exist_ok=True)
        with (root / f"{stem}.jsonl").open("ab") as f:
            for r in rows:   # a dict is one JSON row; a str is written as it is (a junk line)
                f.write((json.dumps(r) if isinstance(r, dict) else r).encode("utf-8") + b"\n")

    def call(self, route, query="", marker="checks", store=None, now=NOW):
        return checks.handle(route, query, marker, now=now, store=store or self.store())


def row(ts, kind="scan", **over):
    base = {"ts": ts, "kind": kind, "tally": "0 major", "major": 0, "small": 0, "state": None, "lines": ["a line"]}
    base.update(over)
    return base


class ParseTest(Base):
    def test_good_rows_kept_bad_skipped_and_values_coerced(self):
        self.write("2026-01", [
            row("2026-01-15T09:00"), "not json", json.dumps([1, 2]), row("2026-13-01T09:00"), row("1999-01-01T09:00"),
            row("2026-01-15 09:00"), row("2026-01-15T09:01", kind="Bad Kind"), row("2026-01-15T09:02", kind="constructor"),
            row("2026-01-15T09:03", kind="GUARD", major=True, small="3", lines="x", state=5),
            row("2026-01-15T09:04:59", kind="scan", major=12345, small=-4, lines=["", None, "ok", 7], state="running"),
        ])
        rows = self.store().query({"since": "2026-01-01"}, NOW)["rows"]
        self.assertEqual([r["ts"] for r in rows], ["2026-01-15T09:04", "2026-01-15T09:03", "2026-01-15T09:00"])
        coerced = rows[1]
        self.assertEqual((coerced["kind"], coerced["major"], coerced["small"], coerced["lines"], coerced["state"]),
                         ("guard", 0, 0, [], None))
        last = rows[0]
        self.assertEqual((last["major"], last["small"], last["lines"], last["cut"], last["cls"]),
                         (9999, 0, ["", "ok"], 0, "working"))

    def test_blank_lines_are_kept_like_the_tool(self):
        # A blank separator line stays (as ""), counts towards the cap, and is not reported as cut.
        self.write("2026-01", [row("2026-01-15T09:00", lines=["head", "", "tail"]),
                               row("2026-01-15T09:01", lines=["x"] * 79 + ["", "a", "b"])])
        rows = self.store().query({"since": "2026-01-01"}, NOW)["rows"]
        self.assertEqual((rows[1]["lines"], rows[1]["cut"]), (["head", "", "tail"], 0))
        self.assertEqual((len(rows[0]["lines"]), rows[0]["lines"][-1], rows[0]["cut"]), (80, "", 2))
        found = self.store().query({"since": "2026-01-01", "grep": "head\n\ntail"}, NOW)["rows"]
        self.assertEqual([r["ts"] for r in found], ["2026-01-15T09:00"])


class BoundsTest(Base):
    def test_tail_read_drops_the_partial_first_line(self):
        self.write("2026-01", [row(f"2026-01-15T09:{m:02d}", lines=["x" * 50]) for m in range(30)])
        with mock.patch.object(checks, "FILE_BYTES_MAX", 1000):
            rows = self.store().query({"since": "2026-01-01"}, NOW)["rows"]
        self.assertTrue(0 < len(rows) < 30)
        self.assertEqual(rows[0]["ts"], "2026-01-15T09:29")

    def test_long_lines_and_caps(self):
        many = [f"line {i}" for i in range(200)]
        self.write("2026-01", [row("2026-01-15T09:00", lines=["y" * (70 * 1024)]),
                               row("2026-01-15T09:01", lines=many + ["z" * 5000], tally="t" * 999, state="s" * 999)])
        r = self.store().query({"since": "2026-01-01"}, NOW)["rows"]
        self.assertEqual(len(r), 1)
        self.assertEqual(len(r[0]["lines"]), checks.ROW_LINES_MAX)
        self.assertEqual(r[0]["cut"], 121)
        self.assertLessEqual(len(r[0]["tally"]), checks.TALLY_MAX)
        self.assertLessEqual(len(r[0]["state"]), checks.STATE_MAX)
        self.assertTrue(r[0]["tally"].endswith("…"))

    def test_rows_per_month_and_kinds_capped(self):
        rows = [row(f"2026-01-15T{h:02d}:{m:02d}", kind=f"k{(h * 60 + m) % 9}") for h in range(9) for m in range(60)]
        self.write("2026-01", rows)
        with mock.patch.object(checks, "ROWS_PER_MONTH_MAX", 100):
            q = self.store().query({"since": "2026-01-01", "limit": 0}, NOW)
        self.assertEqual(q["total"], 100)
        self.assertEqual(len(q["kinds"]), checks.KINDS_MAX + 1)
        self.assertEqual(q["kinds"][-1]["kind"], "other")

    def test_deep_json_and_huge_line_are_fast(self):
        self.root.mkdir()
        with (self.root / "2026-01.jsonl").open("wb") as f:
            f.write(b"[" * 5000 + b"\n")
            f.write(json.dumps(row("2026-01-15T09:00")).encode() + b"\n")
            f.write(b"x" * 8_000_000)   # 8 MB, under FILE_BYTES_MAX: read whole, then skipped
        t = time.time()
        q = self.store().query({"since": "2026-01-01"}, NOW)
        self.assertLess(time.time() - t, 2)
        self.assertEqual(q["total"], 1)


class LinksTest(Base):
    def link_or_skip(self, make):
        try:
            make()
        except (OSError, NotImplementedError) as exc:
            self.skipTest(f"cannot make a link here: {exc}")

    def test_hard_linked_month_is_refused(self):
        self.write("2026-01", [row("2026-01-15T09:00")])
        self.link_or_skip(lambda: os.link(self.root / "2026-01.jsonl", self.dir / "other.jsonl"))
        self.assertFalse(self.store().enabled())

    def test_symlinked_month_is_refused(self):
        self.write("2026-01", [row("2026-01-15T09:00")], root=self.dir / "real")
        self.root.mkdir()
        self.link_or_skip(lambda: os.symlink(self.dir / "real" / "2026-01.jsonl", self.root / "2026-01.jsonl"))
        self.assertFalse(self.store().enabled())

    def test_linked_folder_turns_it_off(self):
        self.write("2026-01", [row("2026-01-15T09:00")], root=self.dir / "real")
        link = self.dir / "link"
        if os.name == "nt":
            import _winapi
            self.link_or_skip(lambda: _winapi.CreateJunction(str(self.dir / "real"), str(link)))
        else:
            self.link_or_skip(lambda: os.symlink(self.dir / "real", link, target_is_directory=True))
        self.assertFalse(self.store(link).enabled())
        self.assertTrue(self.store(self.dir / "real").enabled())

    def test_unc_folder_is_never_touched(self):
        touched = []
        real_lstat, real_scandir, real_open = os.lstat, os.scandir, open

        def watch(real):
            def call(target, *args, **kwargs):
                if "host" in str(target):
                    touched.append(str(target))
                return real(target, *args, **kwargs)
            return call
        with mock.patch("os.lstat", watch(real_lstat)), mock.patch("os.scandir", watch(real_scandir)), \
                mock.patch("builtins.open", watch(real_open)):
            for root in ("\\\\host\\share\\checks", "//host/share/checks"):
                self.assertFalse(checks.Store(Path(root)).enabled())
                self.assertEqual(checks.handle("/api/checks", "", "checks", store=checks.Store(Path(root))),
                                 (200, {"enabled": False}))
        self.assertEqual(touched, [])

    def test_paths_inside_rows_are_never_opened(self):
        self.write("2026-01", [row("2026-01-15T09:00", lines=["\\\\host\\share\\x", "CON", "C:\\hostfile.txt"],
                                   state="\\\\host\\s", tally="//host/y")])
        touched = []
        real_lstat, real_open = os.lstat, open

        def watch(real):
            def call(target, *args, **kwargs):
                text = str(target)
                if "host" in text or text.endswith("CON"):
                    touched.append(text)
                return real(target, *args, **kwargs)
            return call
        with mock.patch("os.lstat", watch(real_lstat)), mock.patch("builtins.open", watch(real_open)):
            store = self.store()
            for route in checks.ROUTES:
                self.call(route, "since=2026-01-01", store=store)
        self.assertEqual(touched, [])

    def test_relative_or_missing_folder_is_off(self):
        self.assertFalse(checks.Store(Path("relative/checks")).enabled())
        self.assertFalse(checks.Store(None).enabled())
        self.assertFalse(self.store(self.dir / "missing").enabled())


class FixtureTest(Base):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        cls.fx_root = Path(cls.tmp.name) / "checks"
        cls.rows = make_fixture(cls.fx_root, days=14, now=NOW)

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def setUp(self):
        super().setUp()
        self.root = self.fx_root

    def all_rows(self, p, store=None):
        store = store or self.store()
        out, p = [], dict(p, limit=500)
        while True:
            q = store.query(p, NOW)
            out.extend(q["rows"])
            if not q["more"]:
                return out
            p["before"] = q["next"]


class FilterSemanticsTest(FixtureTest):
    CASES = [
        {}, {"kind": "codex"}, {"kind": "ds"}, {"since": "2026-01-14"}, {"since": "6h"}, {"since": "2d", "until": "1d"},
        {"since": "2026-01-10", "until": "2026-01-12"}, {"since": "2026-01-14T08:00", "until": "2026-01-14T10:30"},
        {"since": "2026-01-14T08:00:30"}, {"grep": "STATE: RUN"}, {"grep": "detail line 3[0-9]"}, {"major": True},
        {"kind": "guard", "major": True}, {"kind": "ds", "grep": "paused", "since": "3d"},
        {"since": "2026-01-14", "limit": 5}, {"kind": "codex", "until": "2026-01-03"},
    ]

    def test_same_rows_as_the_tool(self):
        store = self.store()
        for case in self.CASES:
            with self.subTest(case=case):
                limit = case.get("limit")
                p = {k: v for k, v in case.items() if k != "limit"}
                p.setdefault("since", "2025-12-01")
                want = ref_find(self.rows, NOW, **{**p, "limit": limit})
                if limit:
                    got = store.query({**p, "limit": limit}, NOW)["rows"]
                else:
                    got = self.all_rows(p, store)
                self.assertEqual([(r["ts"], r["kind"]) for r in reversed(got)], [(r["ts"], r["kind"]) for r in want])

    def test_a_bare_date_as_until_includes_that_day(self):
        got = self.store().query({"since": "2026-01-14", "until": "2026-01-14", "limit": 0}, NOW)
        self.assertEqual(got["total"], len([r for r in self.rows if r["ts"].startswith("2026-01-14")]))


class PagingTest(FixtureTest):
    def test_following_next_visits_every_row_once(self):
        got = self.all_rows({"since": "2026-01-10"})
        ids = [r["id"] for r in got]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual(len(ids), len(ref_find(self.rows, NOW, since="2026-01-10")))

    def test_many_rows_in_one_minute(self):
        root = self.dir / "same"
        self.write("2026-01", [row("2026-01-15T09:00", kind=f"k{i % 3}", lines=[str(i)]) for i in range(30)], root=root)
        store, seen, p = self.store(root), [], {"since": "2026-01-01", "limit": 7}
        while True:
            q = store.query(p, NOW)
            seen += [r["lines"][0] for r in q["rows"]]
            if not q["more"]:
                break
            p["before"] = q["next"]
        self.assertEqual(sorted(seen, key=int), [str(i) for i in range(30)])

    def test_stale_or_malformed_cursor_is_400(self):
        self.assertEqual(self.call("/api/checks", "before=2026-01:7")[0], 400)
        self.assertEqual(self.call("/api/checks", "before=2026-01:7")[1], {"error": "stale cursor"})
        self.assertEqual(self.call("/api/checks", "before=../x")[0], 400)

    def test_page_chars_end_a_page_early(self):
        with mock.patch.object(checks, "PAGE_CHARS_MAX", 300):
            q = self.store().query({"since": "1d", "limit": 200}, NOW)
        self.assertTrue(q["more"])
        self.assertLess(len(q["rows"]), 200)
        self.assertGreaterEqual(len(q["rows"]), 1)


class SummaryTest(FixtureTest):
    def test_kind_counts_ignore_the_chosen_kind(self):
        store = self.store()
        all_ = store.query({"since": "1d", "limit": 0}, NOW)
        one = store.query({"since": "1d", "kind": "scan", "limit": 0}, NOW)
        self.assertEqual(all_["kinds"], one["kinds"])
        self.assertEqual(one["total"], next(k["n"] for k in all_["kinds"] if k["kind"] == "scan"))

    def test_kinds_respect_ds_major_and_grep(self):
        store = self.store()
        ds = store.query({"since": "3d", "kind": "ds", "limit": 0}, NOW)
        self.assertEqual([k["kind"] for k in ds["kinds"]], ["codex"])
        mj = store.query({"since": "14d", "major": True, "limit": 0}, NOW)
        self.assertTrue(all(k["n"] == k["majorRows"] for k in mj["kinds"]))
        gr = store.query({"since": "14d", "grep": "^Scanner", "limit": 0}, NOW)
        self.assertEqual([k["kind"] for k in gr["kinds"]], ["scan"])

    def test_spark_sev_last_and_days(self):
        q = self.store().query({"since": "1d", "limit": 0}, NOW)
        for k in q["kinds"]:
            self.assertEqual(len(k["spark"]), checks.SPARK_SLOTS)
            self.assertEqual(sum(k["spark"]), k["n"])
            for n, sev in zip(k["spark"], k["sev"]):
                self.assertIn(sev, (0, 1, 2))
                if not n:
                    self.assertEqual(sev, 0)
            want = ref_find(self.rows, NOW, kind=k["kind"], since="1d")[-1]
            self.assertEqual(k["last"]["ts"], want["ts"])
            if k["majorRows"]:
                self.assertIn(2, k["sev"])
        self.assertEqual(sum(d["n"] for d in q["days"]), q["total"])
        self.assertEqual([d["day"] for d in q["days"]], sorted([d["day"] for d in q["days"]], reverse=True))
        self.assertEqual(q["states"]["n"], len(ref_find(self.rows, NOW, kind="ds", since="1d")))

    def test_more_than_six_kinds_give_other(self):
        root = self.dir / "many"
        self.write("2026-01", [row(f"2026-01-15T09:{i:02d}", kind=f"kind{i}") for i in range(10)]
                   + [row("2026-01-15T09:30", kind="other")], root=root)
        q = self.store(root).query({"since": "2026-01-15", "limit": 0}, NOW)
        self.assertEqual(len(q["kinds"]), 7)
        self.assertEqual(q["kinds"][-1], {**q["kinds"][-1], "kind": "other", "n": 5})


class SeriesTest(FixtureTest):
    def test_auto_table(self):
        store = self.store()
        for since, size in (("6h", 10), ("24h", 10), ("3d", 30), ("7d", 60), ("30d", 360), ("100d", 1440)):
            with self.subTest(since=since):
                b = store.series({"since": since}, NOW)["bucket"]
                self.assertEqual(b["minutes"], size)
                self.assertLessEqual(b["count"], checks.BUCKETS_AUTO)

    def test_too_fine_is_coarsened(self):
        b = self.store().series({"since": "30d", "bucket": "10m"}, NOW)["bucket"]
        self.assertTrue(b["coarsened"])
        self.assertLessEqual(b["count"], checks.BUCKETS_MAX)
        self.assertEqual(b["requested"], "10m")

    def test_arrays_add_up_and_align(self):
        store = self.store()
        for p in ({"since": "24h"}, {"since": "7d", "kind": "codex"}, {"since": "3d", "major": True}):
            s = store.series(p, NOW)
            q = store.query({**p, "kind": None, "limit": 0}, NOW)
            count = s["bucket"]["count"]
            for arr in s["n"] + s["majors"] + s["smalls"]:
                self.assertEqual(len(arr), count)
            self.assertEqual(sum(map(sum, s["n"])), sum(k["n"] for k in q["kinds"]))
            self.assertEqual(sum(map(sum, s["majors"])), sum(k["majors"] for k in q["kinds"]))
            start = datetime.fromisoformat(s["bucket"]["start"])
            self.assertEqual((start.hour * 60 + start.minute) % s["bucket"]["minutes"], 0)

    def test_bucket_state_is_blocked_if_any_else_newest(self):
        root = self.dir / "st"
        self.write("2026-01", [row("2026-01-15T09:00", state="needs you"), row("2026-01-15T09:05", state="running"),
                               row("2026-01-15T09:10", state="paused"), row("2026-01-15T09:15", state="done ok")],
                   root=root)
        s = self.store(root).series({"since": "2026-01-15T09:00", "until": "2026-01-15T09:20", "bucket": "10m"}, NOW)
        self.assertEqual(s["state"]["cls"], ["blocked", "done"])
        self.assertEqual(s["state"]["n"], [2, 2])
        self.assertEqual(s["state"]["text"][1], "done ok")
        plain = self.dir / "plain"
        self.write("2026-01", [row("2026-01-15T09:00")], root=plain)
        self.assertIsNone(self.store(plain).series({"since": "2026-01-15"}, NOW)["state"])


class StateClassTest(unittest.TestCase):
    def test_phrases(self):
        table = {"still stopped at your request": "idle", "it's still stopped": "idle", "needs you.": "blocked",
                 "running again; step 4": "working", "{STATE}": "other", "": "other", "Done. All green": "done",
                 "currently building the index": "working", "it is now crashed": "blocked", None: "other",
                 "still it is now running": "other"}
        for text, want in table.items():
            self.assertEqual(checks.state_class(text), want, text)


class DaysTest(FixtureTest):
    def test_totals_match_a_reference_count(self):
        d = checks.Store(self.root).days(NOW)
        ref = {}
        for r in self.rows:
            ref[r["ts"][:10]] = ref.get(r["ts"][:10], 0) + 1
        self.assertEqual({x["day"]: sum(x["n"]) for x in d["days"]}, ref)
        self.assertEqual(d["last"], "2026-01-15")
        self.assertEqual(d["first"], min(ref))

    def test_second_call_opens_nothing_unchanged_and_append_rereads_one(self):
        root = self.dir / "two"
        self.write("2025-12", [row("2025-12-20T09:00")], root=root)
        self.write("2026-01", [row("2026-01-15T09:00")], root=root)
        store = self.store(root)
        store.days(NOW)
        self.assertEqual(store.parses, 2)
        with mock.patch.object(checks, "_feed_open", side_effect=AssertionError("opened")):
            store.days(NOW)
        self.write("2026-01", [row("2026-01-15T09:05")], root=root)
        store.days(NOW)
        self.assertEqual(store.parses, 3)
        self.assertEqual(sum(sum(x["n"]) for x in store.days(NOW)["days"]), 3)


class CacheTest(Base):
    def test_cache_bounded_and_unchanged_not_reparsed(self):
        for m in range(1, 9):
            self.write(f"2025-{m:02d}", [row(f"2025-{m:02d}-10T09:00")])
        store = self.store()
        store.query({"since": "2025-01-01", "until": "2025-04-01"}, datetime(2025, 4, 1))
        store.query({"since": "2025-04-01", "until": "2025-07-09"}, datetime(2025, 7, 9))
        self.assertLessEqual(len(store._rows), checks.CACHE_MONTHS)
        before = store.parses
        store.query({"since": "2025-05-01", "until": "2025-07-09"}, datetime(2025, 7, 9))
        self.assertEqual(store.parses, before)

    def test_enabled_uses_totals_after_rows_are_evicted(self):
        for m in range(1, 9):
            self.write(f"2025-{m:02d}", [row(f"2025-{m:02d}-10T09:00")])
        store = self.store()
        self.assertTrue(store.enabled())
        store.query({"since": "2025-01-01", "until": "2025-06-01"}, datetime(2025, 6, 1))   # pushes August out
        self.assertNotIn("2025-08", store._rows)
        before = store.parses
        self.assertTrue(store.enabled())
        self.assertEqual(store.parses, before)


class GrepTest(FixtureTest):
    def test_waiting_for_another_search_gives_up_as_slow(self):
        self.assertTrue(checks._GREP_LOCK.acquire(timeout=5))
        try:
            with mock.patch.object(checks, "GREP_TIMEOUT_S", 0.2):
                t = time.time()
                self.assertEqual(checks.grep_texts("a", ["a"]), (None, "slow"))
                self.assertLess(time.time() - t, 1.5)
        finally:
            checks._GREP_LOCK.release()

    def test_catastrophic_pattern_is_slow_and_server_stays_responsive(self):
        root = self.dir / "slow"
        self.write("2026-01", [row("2026-01-15T09:00", lines=["a" * 40])], root=root)
        store = self.store(root)
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), __import__("server").Handler)
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        port = httpd.server_address[1]
        result = {}
        with mock.patch.object(checks, "GREP_TIMEOUT_S", 0.5), mock.patch.object(checks, "STORE", store):
            def slow():
                t = time.time()
                result["got"] = checks.handle("/api/checks", "grep=(a%2B)%2Bb&since=2026-01-01", "checks", now=NOW)
                result["s"] = time.time() - t
            th = threading.Thread(target=slow)
            th.start()
            time.sleep(0.1)
            t = time.time()
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
            conn.request("GET", "/api/checks/days", headers={"Host": f"127.0.0.1:{port}"})
            self.assertEqual(conn.getresponse().status, 200)
            conn.close()
            self.assertLess(time.time() - t, 1.0)
            th.join()
        self.assertEqual(result["got"][0], 200)
        self.assertEqual(result["got"][1]["grep"], "slow")
        self.assertEqual(result["got"][1]["rows"], [])
        self.assertLess(result["s"], 2.5)

    def test_bad_long_and_headerless(self):
        self.assertEqual(self.call("/api/checks", "grep=("), (400, {"error": "bad pattern"}))
        self.assertEqual(self.call("/api/checks", "grep=" + "a" * 201)[0], 400)

    def test_times_outside_the_row_years_are_400(self):
        for q in ("until=0001-01-01", "since=0001-01-01", "since=1999-12-31", "until=9999-12-31T23:59",
                  "since=99999d"):
            for route in ("/api/checks", "/api/checks/series"):
                self.assertEqual(self.call(route, q)[0], 400, (route, q))
        self.assertEqual(self.call("/api/checks", "since=2000-01-01&until=2100-12-31")[0], 200)

    def test_source_has_no_invisible_characters(self):
        # The sanitizer's pattern is written with escapes, so no editor can silently change it.
        with open(checks.__file__, encoding="utf-8") as f:
            text = f.read()
        hidden = re.compile("[\u061c\u200b-\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]")
        self.assertIsNone(hidden.search(text))
        for ch in "\u061c\u200e\u200f\u2028\u202e\u2066":
            self.assertEqual(checks.clean("a" + ch + "b", 10), "a b")
        self.assertEqual(self.call("/api/checks", "grep=a", marker=None)[0], 403)
        self.assertEqual(self.call("/api/checks/series", "grep=a", marker="other")[0], 403)

    def test_normal_pattern_matches_the_reference(self):
        code, q = self.call("/api/checks", "grep=state%3A+(paused|needs)&since=5d&limit=500")
        self.assertEqual(code, 200)
        want = ref_find(self.rows, NOW, grep="state: (paused|needs)", since="5d")
        self.assertEqual([r["ts"] for r in reversed(q["rows"])], [r["ts"] for r in want])
        self.assertEqual(q["grep"], "ok")


class NotesTest(Base):
    def test_changelog_and_digests(self):
        make_fixture(self.root, days=1, now=NOW)
        (self.root / "digest" / "2026-01-14.md").write_text("old\n", encoding="utf-8")
        (self.root / "digest" / "2026-02-30.md").write_text("bad day\n", encoding="utf-8")
        n = self.store().notes()
        self.assertEqual([e["at"] for e in n["changelog"]], ["2026-01-10 18:38", "2026-01-02 10:00"])
        self.assertEqual(n["changelog"][0]["text"], "- Added states.\n- Row fields: ts, kind.")
        self.assertEqual(n["digests"], ["2026-01-15", "2026-01-14"])
        code, d = self.call("/api/checks/notes", "day=2026-01-15")
        self.assertEqual((code, d["text"], d["cut"]), (200, "# Checks 2026-01-15\n\nAll quiet.", False))

    def test_day_validation_missing_digest_and_caps(self):
        make_fixture(self.root, days=1, now=NOW)
        self.assertEqual(self.call("/api/checks/notes", "day=2026-02-30")[0], 400)
        self.assertEqual(self.call("/api/checks/notes", "day=../../x")[0], 400)
        self.assertEqual(self.call("/api/checks/notes", "day=2026-01-01")[0], 404)
        (self.root / "digest" / "2026-01-13.md").write_text("line\n" * 100000, encoding="utf-8")
        code, d = self.call("/api/checks/notes", "day=2026-01-13")
        self.assertTrue(d["cut"])
        self.assertLessEqual(len(d["text"]), checks.NOTES_BYTES_MAX)
        with (self.root / "CHANGELOG.md").open("a", encoding="utf-8") as f:
            for i in range(80):
                f.write(f"\n## 2026-01-{i % 28 + 1:02d} {i % 24:02d}:00\n" + "x" * 5000 + "\n")
        n = self.store().notes()
        self.assertEqual(len(n["changelog"]), checks.CHANGELOG_ENTRIES_MAX)
        self.assertTrue(all(len(e["text"]) <= checks.CHANGELOG_ENTRY_MAX for e in n["changelog"]))


class ReadOnlyTest(Base):
    def test_routes_change_nothing(self):
        make_fixture(self.root, days=3, now=NOW)

        def snapshot():
            return sorted((str(p.relative_to(self.root)), p.stat().st_size, p.stat().st_mtime_ns)
                          for p in self.root.rglob("*"))
        before = snapshot()
        store = self.store()
        for route in checks.ROUTES:
            for q in ("", "since=24h&kind=ds&major=1", "grep=x&since=3d", "bucket=1h&since=2026-01-13",
                      "day=2026-01-15", "limit=0", "before=2026-01:0", "since=bad"):
                checks.handle(route, q, "checks", now=NOW, store=store)
        self.assertEqual(snapshot(), before)


class ApiTest(Base):
    @classmethod
    def setUpClass(cls):
        import server
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()

    def get(self, path, host=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            conn.putrequest("GET", path, skip_host=True, skip_accept_encoding=True)
            conn.putheader("Host", host or f"127.0.0.1:{self.port}")
            for k, v in (headers or {}).items():
                conn.putheader(k, v)
            conn.endheaders()
            resp = conn.getresponse()
            return resp.status, resp.headers, resp.read()
        finally:
            conn.close()

    def with_store(self, root):
        p = mock.patch.object(checks, "STORE", checks.Store(root))
        p.start()
        self.addCleanup(p.stop)

    def test_loopback_served_other_host_refused(self):
        make_fixture(self.root, days=1)
        self.with_store(self.root)
        status, headers, body = self.get("/api/checks?since=24h&limit=0")
        self.assertEqual(status, 200)
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        self.assertTrue(json.loads(body)["enabled"])
        self.assertEqual(self.get("/api/checks", host="evil.example")[0], 421)
        self.assertEqual(self.get("/api/checks/nope")[0], 404)

    def test_off_for_missing_empty_and_invalid_folders(self):
        (self.dir / "empty").mkdir()
        (self.dir / "junk").mkdir()
        (self.dir / "junk" / "2026-01.jsonl").write_text("nope\n{}\n[1]\n", encoding="utf-8")
        for root in (self.dir / "missing", self.dir / "empty", self.dir / "junk"):
            self.with_store(root)
            for route in checks.ROUTES:
                status, _, body = self.get(route)
                self.assertEqual((status, json.loads(body)), (200, {"enabled": False}), (root, route))

    def test_hostile_text_comes_back_as_clean_json(self):
        nasty = ["<script>alert(1)</script>", "</script><b>", "a\u2028b", "\ud800lone", "nul\x00here", "rtl\u202eevil",
                 "\u2066iso\u2069",
                 "alm\u061cmark", "lrm\u200emark", "rlm\u200fmark"]
        rows = [row("2026-01-15T09:00", kind="scan", lines=nasty, tally="\u202e" + nasty[0], state=nasty[3])]
        rows += [row(f"2026-01-15T09:{i + 1:02d}", kind=f"k{i}") for i in range(50)]
        self.write("2026-01", rows)
        self.with_store(self.root)
        t = time.time()
        status, _, body = self.get("/api/checks?since=2026-01-15&until=2026-01-15&limit=500",
                                   headers={"X-Agent-Dash": "checks"})
        self.assertLess(time.time() - t, 2)
        self.assertEqual(status, 200)
        data = json.loads(body.decode("utf-8"))
        bad = re.compile("[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ud800-\udfff]")

        def strings(v):
            if isinstance(v, str):
                yield v
            elif isinstance(v, dict):
                for x in v.values():
                    yield from strings(x)
            elif isinstance(v, list):
                for x in v:
                    yield from strings(x)
        for s in strings(data):
            self.assertIsNone(bad.search(s), repr(s))
        first = data["rows"][-1]
        self.assertEqual(first["lines"][0], "<script>alert(1)</script>")


if __name__ == "__main__":
    unittest.main()
