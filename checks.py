"""Check log: a read-only browser over a log of automated monitoring checks (the /api/checks routes).

The folder (paths.CHECKS_DIR, env AGENT_DASH_CHECKS) holds:

  YYYY-MM.jsonl          one JSON object per line, appended by whatever runs the checks:
                         {"ts": "2026-01-15T09:22", "kind": "scan", "tally": "0 major, 1 small", "major": 0,
                          "small": 1, "state": null, "lines": ["Scanner check 09:22 - 0 major, 1 small", ...]}
  CHANGELOG.md           optional; entries start with a line "## YYYY-MM-DD HH:MM"
  digest/YYYY-MM-DD.md   optional; a written day summary

Everything in the folder is untrusted input. The folder is used only when it is absolute, not a UNC or device
path, and a plain directory (no link or junction); files are opened only when they are plain, regular and have
one hard link, and are checked again after opening. Every read is capped (the constants below), every string is
cleaned of control and bidirectional characters, and no path named inside a row is ever opened. Nothing here
writes to the folder. A regex search never runs in this process: it runs in a short-lived child Python
(isolated mode) that is killed after GREP_TIMEOUT_S, and only for requests that carry the page's header.

Selection follows the log's own command-line tool (`checklog.py find`): since <= ts < until; kind "ds" means
rows with a state; major means major > 0; grep is re.search(pattern, re.I) over the row's lines joined by "\n".
"""
import json
import os
import re
import stat
import subprocess
import sys
import threading
from collections import OrderedDict, namedtuple
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qs

from graph import JS_RESERVED, _feed_entries, _feed_open, _plain, _plain_dir
from paths import CHECKS_DIR

MONTHS_MAX = 60                      # month files considered, newest first by name
FILE_BYTES_MAX = 8 * 1024 * 1024     # bytes read from the end of one month file
LINE_BYTES_MAX = 64 * 1024           # a longer JSONL line is skipped
ROWS_PER_MONTH_MAX = 20000           # newest rows kept per month file
ROW_LINES_MAX = 80                   # lines kept per row
LINE_CHARS_MAX = 1200                # characters per line
TALLY_MAX = 240                      # characters of a row's tally
STATE_MAX = 400                      # characters of a row's state
STATE_TEXT_MAX = 160                 # characters of state text in a summary or a bucket
COUNT_MAX = 9999                     # largest major / small count
KINDS_MAX = 6                        # kinds named in a summary or a series; the rest are "other"
CACHE_MONTHS = 5                     # parsed month files kept in memory (least recently used goes first)
WINDOW_DAYS_MAX = 100                # days one list or series request may cover
LIMIT_DEFAULT, LIMIT_MAX = 200, 500  # rows per page
PAGE_CHARS_MAX = 400000              # characters of line text per page (a page ends early, at least one row)
BUCKET_MINUTES = (10, 30, 60, 360, 1440)   # allowed bucket sizes
BUCKETS_AUTO = 170                   # buckets "auto" aims for at most
BUCKETS_MAX = 400                    # most buckets a response may hold
SPARK_SLOTS = 24                     # slots in a kind's sparkline
DAYS_MAX = 400                       # days in the day strip
GREP_MAX = 200                       # characters of a search pattern
GREP_TIMEOUT_S = 2.0                 # seconds the search child may run
PARAM_MAX = 256                      # characters of any query value
NOTES_BYTES_MAX = 256 * 1024         # bytes read of the changelog or one digest
CHANGELOG_ENTRIES_MAX = 50           # changelog entries returned
CHANGELOG_ENTRY_MAX = 4000           # characters per changelog entry
DIGESTS_MAX = 120                    # digest days listed

OTHER = "other"
MONTH_NAME = re.compile(r"^\d{4}-(0[1-9]|1[0-2])\.jsonl$")
DIGEST_NAME = re.compile(r"^(\d{4}-\d{2}-\d{2})\.md$")
TS_RE = re.compile(r"(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?")
KIND_RE = re.compile(r"[a-z0-9][a-z0-9_-]{0,23}")
DAY_RE = re.compile(r"\d{4}-\d{2}-\d{2}")
REL_RE = re.compile(r"(\d{1,5})([hd])")
CURSOR_RE = re.compile(r"(\d{4}-\d{2}):(\d{1,12})")
ENTRY_RE = re.compile(r"^## (\d{4}-\d{2}-\d{2} \d{2}:\d{2})", re.M)
# Control characters, line and paragraph separators, and bidirectional controls.
_UNSAFE = re.compile("[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]")
EPOCH = datetime(1970, 1, 1)
YEAR_MIN, YEAR_MAX = 2000, 2100
BUCKET_NAMES = {"10m": 10, "30m": 30, "1h": 60, "6h": 360, "1d": 1440}

_FILLER = {"still", "it's", "its", "it", "is", "now", "again", "currently", "just"}
_CLASS_WORDS = {
    "working": "running working active busy started starting resumed restarted progressing building testing",
    "done": "done finished complete completed passed merged shipped ok succeeded clean",
    "idle": "paused stopped idle waiting sleeping queued halted parked quiet standby",
    "blocked": "needs blocked stuck failed failing error errored crashed broken down",
}
_CLASS_OF = {word: cls for cls, words in _CLASS_WORDS.items() for word in words.split()}
STATE_ORDER = ("blocked", "working", "idle", "done", "other")
_WORD = re.compile(r"[a-z']+")

Row = namedtuple("Row", "minute stem off ts kind tally major small state cls lines cut")
Month = namedtuple("Month", "key rows totals")   # rows: tuple sorted by (minute, off); totals: {day: {kind: [n, mj, sm]}}


def clean(value, cap):
    """A string from a file as safe plain text: control, separator and bidi characters become spaces, lone
    surrogates go, trimmed and cut to cap (ending in an ellipsis when cut). None for a non-string or empty."""
    if not isinstance(value, str):
        return None
    value = _UNSAFE.sub(" ", value[:cap * 2])
    value = value.encode("utf-8", "replace").decode("utf-8").strip()
    if len(value) > cap:
        value = value[:cap - 1].rstrip() + "…"
    return value or None


def _count(value):
    if isinstance(value, bool) or not isinstance(value, int):
        return 0
    return max(0, min(COUNT_MAX, value))


def minute_of(when):
    """Whole wall-clock minutes since 1970-01-01T00:00."""
    return int((when - EPOCH).total_seconds() // 60)


def ts_of(minute):
    return (EPOCH + timedelta(minutes=minute)).strftime("%Y-%m-%dT%H:%M")


def state_class(text):
    """'blocked' | 'working' | 'idle' | 'done' | 'other', from the first meaningful word of a state."""
    if not isinstance(text, str):
        return "other"
    words = _WORD.findall(text.lower()[:120])
    i = 0
    while i < len(words) and i < 3 and words[i] in _FILLER:
        i += 1
    return _CLASS_OF.get(words[i], "other") if i < len(words) else "other"


def parse_when(text, now, end=False):
    """A since/until value as a datetime (section 4 of the plan; same meaning as checklog.py). ValueError for
    anything else. Seconds round up to the next minute, so minute rows compare as the tool compares them."""
    if not isinstance(text, str):
        raise ValueError("bad time")
    m = REL_RE.fullmatch(text)
    try:
        if m:
            n = int(m.group(1))
            return now - (timedelta(hours=n) if m.group(2) == "h" else timedelta(days=n))
        if DAY_RE.fullmatch(text):
            t = datetime(int(text[:4]), int(text[5:7]), int(text[8:10]))
            return t + timedelta(days=1) if end else t
        m = TS_RE.fullmatch(text)
        if m:
            y, mo, d, hh, mi, ss = (int(g) if g else 0 for g in m.groups())
            t = datetime(y, mo, d, hh, mi, ss)
            return t.replace(second=0) + timedelta(minutes=1) if ss else t
    except OverflowError:
        raise ValueError("bad time") from None
    raise ValueError("bad time")


def bucket_minutes(span_start, span_end, requested):
    """(minutes, coarsened) for a window of whole minutes [span_start, span_end). requested: 'auto' or a size in
    minutes. Buckets align to multiples of the size from midnight."""
    def count(size):
        return -(-(span_end - (span_start // size) * size) // size)
    if requested == "auto":
        for size in BUCKET_MINUTES:
            if count(size) <= BUCKETS_AUTO:
                return size, False
        return BUCKET_MINUTES[-1], False
    if count(requested) <= BUCKETS_MAX:
        return requested, False
    for size in BUCKET_MINUTES:
        if size > requested and count(size) <= BUCKETS_MAX:
            return size, True
    return BUCKET_MINUTES[-1], True


_GREP_CHILD = """
import json, re, sys
src = sys.stdin.buffer
try:
    rx = re.compile(json.loads(src.readline()), re.I)
except (re.error, ValueError, RecursionError, OverflowError):
    sys.exit(2)
sys.stdout.write(json.dumps([i for i, line in enumerate(src) if rx.search(json.loads(line))]))
"""
_GREP_LOCK = threading.Lock()


def grep_texts(pattern, texts):
    """(indexes of the texts the pattern finds, None) or (None, 'bad' | 'slow' | 'off'). The pattern is compiled
    and run only in a child Python process, killed after GREP_TIMEOUT_S."""
    if not sys.executable:
        return None, "off"
    payload = "".join(json.dumps(t) + "\n" for t in [pattern, *texts]).encode("utf-8")
    if not _GREP_LOCK.acquire(timeout=GREP_TIMEOUT_S):
        return None, "slow"                    # searches do not queue without limit
    try:
        try:
            out = subprocess.run([sys.executable, "-I", "-S", "-c", _GREP_CHILD], input=payload, capture_output=True,
                                 timeout=GREP_TIMEOUT_S, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except subprocess.TimeoutExpired:
            return None, "slow"
        except (OSError, ValueError):
            return None, "off"
    finally:
        _GREP_LOCK.release()
    if out.returncode == 2:
        return None, "bad"
    if out.returncode != 0:
        return None, "off"
    try:
        hits = json.loads(out.stdout.decode("utf-8"))
    except ValueError:
        return None, "off"
    if not isinstance(hits, list):
        return None, "off"
    return [i for i in hits if isinstance(i, int) and 0 <= i < len(texts)], None


def _parse_row(obj, stem, off):
    if not isinstance(obj, dict):
        return None
    ts = obj.get("ts")
    m = TS_RE.fullmatch(ts) if isinstance(ts, str) else None
    if not m:
        return None
    try:
        y, mo, d, hh, mi, ss = (int(g) if g else 0 for g in m.groups())
        when = datetime(y, mo, d, hh, mi, ss)
    except ValueError:
        return None
    if not YEAR_MIN <= y <= YEAR_MAX:
        return None
    kind = obj.get("kind")
    kind = kind.lower() if isinstance(kind, str) else None
    if not kind or not KIND_RE.fullmatch(kind) or kind in JS_RESERVED:
        return None
    raw = obj.get("lines")
    lines, cut = [], 0
    if isinstance(raw, list):
        for item in raw:
            if not isinstance(item, str):
                continue                       # not text: dropped, as the tool would fail on it
            if len(lines) >= ROW_LINES_MAX:
                cut += 1                       # only what the cap removed counts as cut
            else:
                lines.append(clean(item, LINE_CHARS_MAX) or "")   # a blank line stays, as an empty string
    state = clean(obj.get("state"), STATE_MAX)
    return Row(minute_of(when.replace(second=0)), stem, off, when.strftime("%Y-%m-%dT%H:%M"), kind,
               clean(obj.get("tally"), TALLY_MAX) or "", _count(obj.get("major")), _count(obj.get("small")),
               state, state_class(state) if state else None, tuple(lines), cut)


def _totals(rows):
    out = {}
    for r in rows:
        t = out.setdefault(r.ts[:10], {}).setdefault(r.kind, [0, 0, 0])
        t[0] += 1
        t[1] += r.major
        t[2] += r.small
    return out


def _top_kinds(counts):
    """The KINDS_MAX kinds with the most rows, sorted by name, then 'other' when any are left."""
    named = sorted((k for k in counts if k != OTHER), key=lambda k: (-counts[k], k))
    top = sorted(named[:KINDS_MAX])
    if len(named) > KINDS_MAX or OTHER in counts:
        top.append(OTHER)
    return top


class Store:
    def __init__(self, root):
        self.root = root
        self._lock = threading.Lock()
        self._rows = OrderedDict()    # stem -> Month, at most CACHE_MONTHS
        self._totals = {}             # stem -> (key, totals)
        self.parses = 0               # month files parsed (for tests)

    # ---- the folder and its month files
    def _folder(self):
        if self.root is None:
            return None
        text = str(self.root)
        if text.startswith(("\\\\", "//")):     # UNC / device path: decided before anything touches it
            return None
        path = Path(text)
        if not path.is_absolute() or not _plain_dir(path):
            return None
        return path

    def _months(self, root):
        names = [name for name, _ in _feed_entries(root, dirs=False) if MONTH_NAME.match(name)]
        return sorted(names, reverse=True)[:MONTHS_MAX]

    @staticmethod
    def _key(path):
        try:
            st = os.lstat(path)
        except OSError:
            return None
        if not _plain(st) or not stat.S_ISREG(st.st_mode) or st.st_nlink != 1:
            return None
        return st.st_mtime_ns, st.st_size

    def _parse(self, path, stem):
        opened = _feed_open(path)
        if opened is None:
            return None
        f, st = opened
        with f:
            start = max(0, st.st_size - FILE_BYTES_MAX)
            try:
                f.seek(start)
                data = f.read(FILE_BYTES_MAX)
            except OSError:
                return None
        self.parses += 1
        base = start
        if start > 0:
            cut = data.find(b"\n")
            data = b"" if cut < 0 else data[cut + 1:]
            base = start + (cut + 1 if cut >= 0 else 0)
        rows, pos, size = [], 0, len(data)
        while pos < size:
            nl = data.find(b"\n", pos)
            end = size if nl < 0 else nl
            if 0 < end - pos <= LINE_BYTES_MAX:
                try:
                    obj = json.loads(data[pos:end].decode("utf-8", errors="replace"))
                except (ValueError, RecursionError):
                    obj = None
                row = _parse_row(obj, stem, base + pos)
                if row:
                    rows.append(row)
            pos = end + 1
        rows.sort(key=lambda r: (r.minute, r.off))
        totals = _totals(rows)
        return Month((st.st_mtime_ns, st.st_size), tuple(rows[-ROWS_PER_MONTH_MAX:]), totals)

    def _month(self, root, stem):
        """A month's parsed rows (cached, least recently used goes), or None."""
        path = root / f"{stem}.jsonl"
        with self._lock:
            key = self._key(path)
            if key is None:
                self._rows.pop(stem, None)
                return None
            got = self._rows.get(stem)
            if got is not None and got.key == key:
                self._rows.move_to_end(stem)
                return got
            month = self._parse(path, stem)
            if month is None:
                return None
            self._rows[stem] = month
            self._rows.move_to_end(stem)
            self._totals[stem] = (month.key, month.totals)
            while len(self._rows) > CACHE_MONTHS:
                self._rows.popitem(last=False)
            return month

    def _month_totals(self, root, stem):
        """A month's per-day totals; parsing only for them leaves the row cache alone."""
        path = root / f"{stem}.jsonl"
        with self._lock:
            key = self._key(path)
            if key is None:
                return None
            got = self._rows.get(stem)
            if got is not None and got.key == key:
                return got.totals
            cached = self._totals.get(stem)
            if cached and cached[0] == key:
                return cached[1]
            month = self._parse(path, stem)
            if month is None:
                return None
            self._totals[stem] = (month.key, month.totals)
            return month.totals

    def enabled(self):
        root = self._folder()
        if root is None:
            return False
        for stem in (n[:7] for n in self._months(root)):
            totals = self._month_totals(root, stem)      # the totals cache is never evicted
            if totals:
                return True
        return False

    # ---- selection
    def _window(self, p, now):
        until = parse_when(p["until"], now, end=True) if p.get("until") else None
        end = until or now + timedelta(minutes=1)
        start = parse_when(p["since"], now) if p.get("since") else end - timedelta(days=WINDOW_DAYS_MAX)
        clamped = False
        if end - start > timedelta(days=WINDOW_DAYS_MAX):
            start, clamped = end - timedelta(days=WINDOW_DAYS_MAX), True
        return start, end, clamped

    def _select(self, p, now):
        """(start, end, clamped, facets, listed, grep state) for a request."""
        start, end, clamped = self._window(p, now)
        lo, hi = minute_of(start), minute_of(end)
        root = self._folder()
        rows = []
        if root is not None and lo < hi:
            first, last = start.strftime("%Y-%m"), end.strftime("%Y-%m")
            for name in self._months(root):
                stem = name[:7]
                if first <= stem <= last:
                    month = self._month(root, stem)
                    if month:
                        rows.extend(r for r in month.rows if lo <= r.minute < hi)
        rows.sort(key=lambda r: (r.minute, r.stem, r.off))
        kind = p.get("kind") or ""
        if p.get("major"):
            rows = [r for r in rows if r.major > 0]
        if kind == "ds":
            rows = [r for r in rows if r.state]
        grep = None
        if p.get("grep"):
            hits, err = grep_texts(p["grep"], ["\n".join(r.lines) for r in rows])
            if err == "slow":
                rows, grep = [], "slow"
            elif err:
                raise SearchError(err)
            else:
                rows, grep = [rows[i] for i in hits], "ok"
        facets = rows
        listed = [r for r in facets if r.kind == kind] if kind and kind != "ds" else facets
        return start, end, clamped, facets, listed, grep

    @staticmethod
    def _window_json(start, end, clamped):
        return {"since": start.strftime("%Y-%m-%dT%H:%M"), "until": end.strftime("%Y-%m-%dT%H:%M"),
                "clamped": clamped}

    @staticmethod
    def _row_json(r):
        return {"id": f"{r.stem}:{r.off}", "ts": r.ts, "kind": r.kind, "tally": r.tally, "major": r.major,
                "small": r.small, "state": r.state, "cls": r.cls, "lines": list(r.lines), "cut": r.cut}

    @staticmethod
    def _states(rows):
        with_state = [r for r in rows if r.state]
        if not with_state:
            return None
        by_class = {}
        for r in with_state:
            by_class[r.cls] = by_class.get(r.cls, 0) + 1
        last = with_state[-1]
        return {"n": len(with_state), "byClass": by_class,
                "last": {"ts": last.ts, "cls": last.cls, "text": clean(last.state, STATE_TEXT_MAX)}}

    def query(self, p, now=None):
        now = now or datetime.now().replace(second=0, microsecond=0)
        start, end, clamped, facets, listed, grep = self._select(p, now)
        lo, hi = minute_of(start), minute_of(end)
        span = max(1, hi - lo)
        # per-kind summary over facets
        counts = {}
        for r in facets:
            counts[r.kind] = counts.get(r.kind, 0) + 1
        top = _top_kinds(counts)
        named = set(top) - {OTHER}
        stats = {k: {"kind": k, "n": 0, "majors": 0, "smalls": 0, "majorRows": 0, "last": None,
                     "spark": [0] * SPARK_SLOTS, "sev": [0] * SPARK_SLOTS} for k in top}
        for r in facets:
            s = stats[r.kind if r.kind in named else OTHER]
            s["n"] += 1
            s["majors"] += r.major
            s["smalls"] += r.small
            s["majorRows"] += 1 if r.major else 0
            s["last"] = {"ts": r.ts, "major": r.major, "small": r.small}
            slot = min(SPARK_SLOTS - 1, max(0, (r.minute - lo) * SPARK_SLOTS // span))
            s["spark"][slot] += 1
            s["sev"][slot] = max(s["sev"][slot], 2 if r.major else 1 if r.small else 0)
        days = {}
        for r in listed:
            d = days.setdefault(r.ts[:10], {"day": r.ts[:10], "n": 0, "majors": 0, "smalls": 0})
            d["n"] += 1
            d["majors"] += r.major
            d["smalls"] += r.small
        newest = listed[::-1]
        before = p.get("before")
        if before:
            ids = [f"{r.stem}:{r.off}" for r in newest]
            if before not in ids:
                raise StaleCursor()
            newest = newest[ids.index(before) + 1:]
        limit = p.get("limit", LIMIT_DEFAULT)
        page, chars = [], 0
        for r in newest[:limit]:
            size = sum(len(x) for x in r.lines)
            if page and chars + size > PAGE_CHARS_MAX:
                break
            page.append(r)
            chars += size
        more = bool(limit) and len(page) < len(newest)
        return {
            "enabled": True, "now": now.strftime("%Y-%m-%dT%H:%M"), "window": self._window_json(start, end, clamped),
            "total": len(listed), "majors": sum(r.major for r in listed), "smalls": sum(r.small for r in listed),
            "majorRows": sum(1 for r in listed if r.major),
            "days": [days[d] for d in sorted(days, reverse=True)],
            "kinds": [stats[k] for k in top], "states": self._states(facets),
            "rows": [self._row_json(r) for r in page],
            "more": more, "next": f"{page[-1].stem}:{page[-1].off}" if more and page else None,
            "grep": grep,
        }

    def series(self, p, now=None):
        now = now or datetime.now().replace(second=0, microsecond=0)
        start, end, clamped, facets, _, grep = self._select(p, now)
        lo, hi = minute_of(start), minute_of(end)
        requested = p.get("bucket") or "auto"
        size, coarsened = bucket_minutes(lo, hi, BUCKET_NAMES.get(requested, "auto"))
        first = (lo // size) * size
        count = max(0, -(-(hi - first) // size))
        counts = {}
        for r in facets:
            counts[r.kind] = counts.get(r.kind, 0) + 1
        kinds = _top_kinds(counts)
        index = {k: i for i, k in enumerate(kinds)}
        other = index.get(OTHER)
        n = [[0] * count for _ in kinds]
        majors = [[0] * count for _ in kinds]
        smalls = [[0] * count for _ in kinds]
        s_cls, s_n, s_text = [None] * count, [0] * count, [None] * count
        any_state = False
        for r in facets:
            b = (r.minute - first) // size
            if not 0 <= b < count:
                continue
            k = index.get(r.kind, other) if r.kind != OTHER else other
            n[k][b] += 1
            majors[k][b] += r.major
            smalls[k][b] += r.small
            if r.state:
                any_state = True
                s_n[b] += 1
                s_text[b] = clean(r.state, STATE_TEXT_MAX)
                if s_cls[b] != "blocked":
                    s_cls[b] = r.cls
        return {
            "enabled": True, "now": now.strftime("%Y-%m-%dT%H:%M"), "window": self._window_json(start, end, clamped),
            "bucket": {"minutes": size, "requested": requested, "coarsened": coarsened, "start": ts_of(first),
                       "count": count},
            "kinds": kinds, "n": n, "majors": majors, "smalls": smalls,
            "state": {"cls": s_cls, "n": s_n, "text": s_text} if any_state else None,
            "grep": grep,
        }

    def days(self, now=None):
        now = now or datetime.now().replace(second=0, microsecond=0)
        today = now.date()
        first_day = today - timedelta(days=DAYS_MAX - 1)
        lo_stem, hi_stem = first_day.strftime("%Y-%m"), today.strftime("%Y-%m")
        lo_day, hi_day = first_day.isoformat(), today.isoformat()
        root = self._folder()
        per_day = {}
        if root is not None:
            for name in self._months(root):
                stem = name[:7]
                if not lo_stem <= stem <= hi_stem:
                    continue
                totals = self._month_totals(root, stem) or {}
                for day, kinds in totals.items():
                    if lo_day <= day <= hi_day:
                        target = per_day.setdefault(day, {})
                        for kind, (cnt, mj, sm) in kinds.items():
                            t = target.setdefault(kind, [0, 0, 0])
                            t[0] += cnt
                            t[1] += mj
                            t[2] += sm
        counts = {}
        for kinds in per_day.values():
            for kind, t in kinds.items():
                counts[kind] = counts.get(kind, 0) + t[0]
        names = _top_kinds(counts)
        index = {k: i for i, k in enumerate(names)}
        other = index.get(OTHER)
        out = []
        for day in sorted(per_day):
            n, mj, sm = [0] * len(names), [0] * len(names), [0] * len(names)
            for kind, t in per_day[day].items():
                i = index.get(kind, other) if kind != OTHER else other
                n[i] += t[0]
                mj[i] += t[1]
                sm[i] += t[2]
            out.append({"day": day, "n": n, "majors": mj, "smalls": sm})
        return {"enabled": True, "now": now.strftime("%Y-%m-%dT%H:%M"), "first": out[0]["day"] if out else None,
                "last": hi_day, "kinds": names, "days": out}

    # ---- notes
    @staticmethod
    def _read_text(path):
        """(text, cut) of a plain file, at most NOTES_BYTES_MAX bytes, or None."""
        opened = _feed_open(path)
        if opened is None:
            return None
        f, _ = opened
        with f:
            try:
                data = f.read(NOTES_BYTES_MAX + 1)
            except OSError:
                return None
        cut = len(data) > NOTES_BYTES_MAX
        return data[:NOTES_BYTES_MAX].decode("utf-8", errors="replace"), cut

    @staticmethod
    def _lines(text, cap):
        out = "\n".join(clean(line, LINE_CHARS_MAX) or "" for line in text.splitlines()).strip("\n")
        return out if len(out) <= cap else out[:cap - 1] + "…"

    def notes(self, day=None):
        root = self._folder()
        if root is None:
            return None
        digest_dir = root / "digest"
        if day is not None:
            if not _plain_dir(digest_dir):
                return None
            got = self._read_text(digest_dir / f"{day}.md")
            if got is None:
                return None
            text, cut = got
            return {"enabled": True, "day": day, "text": self._lines(text, NOTES_BYTES_MAX), "cut": cut}
        entries = []
        got = self._read_text(root / "CHANGELOG.md")
        if got is not None:
            text = got[0]
            heads = list(ENTRY_RE.finditer(text))
            for i, m in enumerate(heads):
                body = text[m.end():heads[i + 1].start() if i + 1 < len(heads) else len(text)]
                entries.append({"at": m.group(1), "text": self._lines(body, CHANGELOG_ENTRY_MAX)})
            entries.sort(key=lambda e: e["at"], reverse=True)
        digests = []
        if _plain_dir(digest_dir):
            for name, _ in _feed_entries(digest_dir, dirs=False):
                m = DIGEST_NAME.match(name)
                if m and _real_day(m.group(1)):
                    digests.append(m.group(1))
        return {"enabled": True, "changelog": entries[:CHANGELOG_ENTRIES_MAX],
                "digests": sorted(digests, reverse=True)[:DIGESTS_MAX]}


class StaleCursor(Exception):
    pass


class SearchError(Exception):
    def __init__(self, reason):
        super().__init__(reason)
        self.reason = reason


def _real_day(text):
    if not DAY_RE.fullmatch(text):
        return False
    try:
        date(int(text[:4]), int(text[5:7]), int(text[8:10]))
    except ValueError:
        return False
    return True


STORE = Store(CHECKS_DIR)
ROUTES = ("/api/checks", "/api/checks/series", "/api/checks/days", "/api/checks/notes")
_TIME_RE = re.compile(r"\d{1,5}[hd]|\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?")


class _Bad(Exception):
    pass


def _params(route, query, marker, now):
    """The validated parameters of a request, or raise _Bad((code, text))."""
    try:
        q = parse_qs(query or "", max_num_fields=20)
    except ValueError:
        raise _Bad((400, "bad query")) from None
    names = {"/api/checks": ("since", "until", "kind", "major", "grep", "limit", "before"),
             "/api/checks/series": ("since", "until", "kind", "major", "grep", "bucket"),
             "/api/checks/notes": ("day",)}.get(route, ())
    raw = {}
    for name in names:
        if name in q:
            value = q[name][0]
            if len(value) > PARAM_MAX:
                raise _Bad((400, f"bad {name}"))
            raw[name] = value
    p = {}
    for name in ("since", "until"):
        if name in raw:
            if not _TIME_RE.fullmatch(raw[name]):
                raise _Bad((400, f"bad {name}"))
            try:
                when = parse_when(raw[name], now, end=name == "until")
            except ValueError:
                raise _Bad((400, f"bad {name}")) from None
            if not YEAR_MIN <= when.year <= YEAR_MAX + 1:      # rows only exist in these years; keeps the maths in range
                raise _Bad((400, f"bad {name}"))
            p[name] = raw[name]
    if "kind" in raw:
        if raw["kind"] != "ds" and not KIND_RE.fullmatch(raw["kind"]):
            raise _Bad((400, "bad kind"))
        p["kind"] = raw["kind"]
    if "major" in raw:
        if raw["major"] not in ("0", "1"):
            raise _Bad((400, "bad major"))
        p["major"] = raw["major"] == "1"
    if "grep" in raw:
        if marker != "checks":
            raise _Bad((403, "search needs the page's header"))
        if not 1 <= len(raw["grep"]) <= GREP_MAX:
            raise _Bad((400, "bad pattern"))
        p["grep"] = raw["grep"]
    if "limit" in raw:
        if not re.fullmatch(r"\d{1,3}", raw["limit"]) or int(raw["limit"]) > LIMIT_MAX:
            raise _Bad((400, "bad limit"))
        p["limit"] = int(raw["limit"])
    if "before" in raw:
        if not CURSOR_RE.fullmatch(raw["before"]):
            raise _Bad((400, "bad cursor"))
        p["before"] = raw["before"]
    if "bucket" in raw:
        if raw["bucket"] != "auto" and raw["bucket"] not in BUCKET_NAMES:
            raise _Bad((400, "bad bucket"))
        p["bucket"] = raw["bucket"]
    if "day" in raw:
        if not _real_day(raw["day"]):
            raise _Bad((400, "bad day"))
        p["day"] = raw["day"]
    return p


def handle(route, query, marker, now=None, store=None):
    """(status, JSON-able payload) for one /api/checks request. Never raises; errors never echo input."""
    store = store or STORE
    try:
        if route not in ROUTES:
            return 404, {"error": "not found"}
        if not store.enabled():
            return 200, {"enabled": False}
        now = now or datetime.now().replace(second=0, microsecond=0)
        try:
            p = _params(route, query, marker, now)
        except _Bad as bad:
            code, text = bad.args[0]
            return code, {"error": text}
        try:
            if route == "/api/checks":
                return 200, store.query(p, now)
            if route == "/api/checks/series":
                return 200, store.series(p, now)
            if route == "/api/checks/days":
                return 200, store.days(now)
            got = store.notes(p.get("day"))
            if got is None:
                return 404, {"error": "no such digest" if p.get("day") else "not found"}
            return 200, got
        except StaleCursor:
            return 400, {"error": "stale cursor"}
        except SearchError as err:
            return 400, {"error": "bad pattern" if err.reason == "bad" else "search unavailable"}
    except Exception:   # noqa: BLE001 - one bad file must not take the route down
        return 500, {"error": "check log unavailable"}
