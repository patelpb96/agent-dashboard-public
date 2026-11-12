# Check-log browser: build plan

A build spec for one implementation pass on branch `checklog-browser`. The planner reviews the result against
section 13. Everything here was checked against the code at `21e98e1` (164 Python tests with 1 skip, 36 Node
tests, all passing).

## 1. What is being built

A window that floats on the 3D plane and lets the user browse a log of automated monitoring checks.

- Collapsed (the default) it is a small chip: one status square per kind, the time of the newest check, and the
  number of checks with major findings in the last 24 hours.
- Expanded it shows, top to bottom: a summary strip with one sparkline cell per kind, one filter row, a
  **Graphs** section that is built only when opened, a list that nests day → repeated run → check → verbatim
  reply lines, and a **Notes** section.
- It only reads. With no check log on disk, nothing appears on the page.

Not in this pass: writing to the log, marking the changelog read, a colour per kind, markdown rendering,
an alarm for a kind that stopped reporting, append-only incremental parsing, any change to how the plane draws.

## 2. Ground rules

1. Work only in this worktree, on branch `checklog-browser`. No commits to `main`, no `git push`, no syncing to
   another checkout. Commit on the branch as you see fit (this plan file may be committed or left out).
2. Port 8765 is probably the user's own running dashboard. Never stop, restart or signal it. Run your own copy
   on another port (`AGENT_DASH_PORT=8799`) with `AGENT_DASH_STATE_DIR` set to a temporary folder, and stop only
   the process you started, by the PID you recorded. Never kill by name or by port.
3. The repo is public. The feature is generic and optional: the folder comes from an environment variable, and
   the panel hides when there is no data. Tests and docs use synthetic rows only. Never copy text from a real
   check log into the repo, and never write an absolute path that contains a user name.
4. The dashboard never writes to the checks folder, never runs anything from it, and never opens a path that is
   named inside a row.
5. Python standard library only, Python 3.10 compatible. No third-party or CDN-loaded script, style or font.
   The two new page files are first-party and served by this server from `STATIC`, as `jev.js` and
   `filters.js` are. That is how this plan reads the repo rule "no new scripts or styles on the page": nothing
   new is loaded from outside, and no stylesheet or second style element is added. Do not reword that rule in
   `AGENTS.md`; the planner raises the reading with the user.
6. Files on disk are untrusted (see `test_security.py` and the open-feed reader in `graph.py`): cap every read,
   follow no links, and put every string on the page as text. The new page code never uses `innerHTML`,
   `outerHTML`, `insertAdjacentHTML` or `document.write`.
7. Keep the footprint in existing files small: `server.py` about 12 lines, `paths.py` 2 lines, `index.html` one
   CSS block plus four small edits, `plane.js` two methods (only for step 7 of section 12).

## 3. Settled decisions

These are decided. Do not reopen them; if one turns out to be unbuildable, say so in your report.

| Topic | Decision | Why |
|---|---|---|
| Default place | A chip at the top edge just right of the Waits window; it expands right and down from the same corner | The only band that is free on wide screens |
| Layer | The lowest floating layer: inserted in the DOM right after `#plane-hint`, no `z-index` | Every existing window (Waits, Closed, Ships, flow panel, camera buttons, Jev line) then paints above it, so it can never cover one |
| Position and size | Drag by the title bar, resize by a corner grip, both remembered per browser; double-click the bar resets | The user can always move it off what they want to see |
| Filtering and bucketing | Done by the server; the page draws | History grows by about 9,000 rows a month |
| Range per request | At most 100 days for the list and the timeline; the day strip covers up to 400 days | Bounded memory and response time |
| Regex search | Runs in a short-lived child Python process with a 2 s timeout, and only for requests that carry a custom header | An in-process regex holds the interpreter lock: one slow pattern would freeze every request |
| Kinds in charts | Told apart by lane position and label. Chart colour is used only for severity and for state | No palette of per-kind colours separates under colour-vision deficiency on all six themes |
| Severity colours | small = `--working`, major = `--jev-red`, quiet = `--muted` | Measured: this pair separates in all six themes, for normal and colour-deficient vision |
| State timeline | One labelled row per state class, with coloured bands on its row | The five state colours do not separate pairwise under colour-vision deficiency, so position and label carry the class |
| Charts | One timeline figure (a lane per kind plus the state rows, one time axis, one readout) and one day strip | Less height, one hover model |
| Page code | `checklog.js` (pure rules, `node --test`) and `checklog-panel.js` (DOM) | The repo's existing split (`filters.js` / `plane.js`) |
| CSS | One delimited block in `index.html`'s style element | Where every other window is styled |
| Refresh | Every 60 s while the tab is visible, plus a refresh button | New checks arrive every few minutes |
| Quiet repeats | Folded into one expandable line, on by default | About half of a busy day's rows are identical repeats |
| Agent links, Notes | Built last; first to be cut (section 12) | Lowest value per line of code |

## 4. The data

Folder: `AGENT_DASH_CHECKS`, default `~/Agent_Scans/checks`.

```
<checks>/YYYY-MM.jsonl          one JSON object per line, appended by whatever runs the checks
<checks>/CHANGELOG.md           optional; entries start with a line "## YYYY-MM-DD HH:MM"
<checks>/digest/YYYY-MM-DD.md   optional; a written day summary
```

A row:

```json
{"ts": "2026-01-15T09:22", "kind": "scan", "tally": "0 major, 1 small", "major": 0, "small": 1,
 "state": null, "lines": ["Scanner check 09:22 - 0 major, 1 small", "Agents: 2 active, 3 idle", "No change."]}
```

| Field | Meaning | Kept as |
|---|---|---|
| `ts` | Local wall-clock time to the minute, no time zone | Must match `YYYY-MM-DDTHH:MM` (seconds allowed and dropped), be a real date, year 2000 to 2100; otherwise the row is skipped |
| `kind` | A short name chosen by the writer | Lower-cased; must match `[a-z0-9][a-z0-9_-]{0,23}` and not be in `graph.JS_RESERVED`; otherwise the row is skipped |
| `tally` | One-line result | Text, at most 240 characters; `""` if missing |
| `major`, `small` | Counts of findings | Integer 0 to 9999; anything else (a bool, a float, text) is 0 |
| `state` | Optional free-text status of something the check watches | Text, at most 400 characters, or `null` |
| `lines` | The reply, line by line, as sent | At most 80 lines of at most 1,200 characters; non-strings and blank lines dropped; the number dropped is reported as `cut` |

The log's writer and reference search tool is a small command-line program, `checklog.py`, kept beside the
checks folder (with the default folder: `~/Agent_Scans/checklog.py`). It is not part of this repo. Read its
`parse_when`, `rows` and `cmd_find` before writing `checks.py`. The API must select the same rows for the same
arguments:

```
when (since / until):
  missing                    no bound
  "<n>h" or "<n>d"           now minus n hours or n days (now = local time cut to the minute)
  "YYYY-MM-DD"               that day at 00:00; as `until` it means the end of that day (the next day at 00:00)
  "YYYY-MM-DDTHH:MM[:SS]"    that time
select:
  since <= ts < until
  kind "ds"                  rows whose state is not empty (any kind); any other kind: rows of exactly that kind
  major                      rows with major > 0
  grep                       re.compile(pattern, re.I).search("\n".join(lines))   (no re.M: "^" is the start of the row)
  limit N                    the newest N of what is left
```

Three deliberate differences: the API orders by time (the tool keeps file order, which is the same thing unless
rows were back-filled); without `until`, the API stops one minute after now, so a row stamped in the future is
not shown; and one request covers at most 100 days (section 5.2, **Window**), where the tool reads everything.

## 5. Server

### 5.1 `paths.py`

Add one docstring line and one constant:

```python
#   AGENT_DASH_CHECKS          a check log to browse: YYYY-MM.jsonl month files, optional CHANGELOG.md and
#                              digest/YYYY-MM-DD.md (default ~/Agent_Scans/checks; a missing folder turns it off)
CHECKS_DIR = _dir("AGENT_DASH_CHECKS", HOME / "Agent_Scans" / "checks")
```

### 5.2 `checks.py` (new, about 450 lines)

Module docstring: what the folder holds, that it is untrusted input, and the bounds below. Public surface:

```python
def state_class(text) -> str                       # "blocked" | "working" | "idle" | "done" | "other"
def parse_when(text, now, end=False) -> datetime   # ValueError for anything section 4 does not list
def bucket_minutes(span_minutes, requested) -> tuple[int, bool]          # (minutes, coarsened)
def grep_texts(pattern, texts) -> tuple[list[int] | None, str | None]   # (hits, None) | (None, "bad" | "slow" | "off")
class Store:
    def __init__(self, root)            # root: Path or None
    def enabled(self) -> bool
    def query(self, p, now=None) -> dict
    def series(self, p, now=None) -> dict
    def days(self, now=None) -> dict
    def notes(self, day=None) -> dict | None
STORE = Store(CHECKS_DIR)
def handle(route, query, marker) -> tuple[int, dict]   # never raises
```

`p` is a dict of already validated values; `handle` does the validation. `now` is injectable so tests are
deterministic; it defaults to `datetime.now().replace(second=0, microsecond=0)`.

**Bounds** (module constants, each with a one-line comment):

| Constant | Value | What it bounds |
|---|---|---|
| `MONTHS_MAX` | 60 | Month files considered, newest first by name |
| `FILE_BYTES_MAX` | 8 MiB | Bytes read from the end of one month file (a partial first line is dropped) |
| `LINE_BYTES_MAX` | 64 KiB | A longer JSONL line is skipped |
| `ROWS_PER_MONTH_MAX` | 20,000 | Newest rows kept per month file |
| `ROW_LINES_MAX`, `LINE_CHARS_MAX` | 80, 1,200 | Lines per row, characters per line |
| `TALLY_MAX`, `STATE_MAX`, `STATE_TEXT_MAX` | 240, 400, 160 | Tally; state in a row; state text in a summary or a bucket |
| `COUNT_MAX` | 9,999 | `major`, `small` |
| `KINDS_MAX` | 6 | Kinds named in a summary or a series; the rest are added up as `other` |
| `CACHE_MONTHS` | 5 | Parsed month files kept in memory (least recently used goes first) |
| `WINDOW_DAYS_MAX` | 100 | Days one list or series request may cover |
| `LIMIT_DEFAULT`, `LIMIT_MAX` | 200, 500 | Rows per page |
| `PAGE_CHARS_MAX` | 400,000 | Characters of line text per page; the page ends early (at least one row) and says `more` |
| `BUCKET_MINUTES` | 10, 30, 60, 360, 1440 | Allowed bucket sizes |
| `BUCKETS_AUTO`, `BUCKETS_MAX` | 170, 400 | Buckets `auto` aims for; most a response may hold |
| `SPARK_SLOTS` | 24 | Slots in a kind's sparkline |
| `DAYS_MAX` | 400 | Days in the day strip |
| `GREP_MAX`, `GREP_TIMEOUT_S` | 200, 2.0 | Pattern length; seconds the search child may run |
| `PARAM_MAX` | 256 | Length of any query value |
| `NOTES_BYTES_MAX` | 256 KiB | Bytes read of the changelog or one digest |
| `CHANGELOG_ENTRIES_MAX`, `CHANGELOG_ENTRY_MAX`, `DIGESTS_MAX` | 50, 4,000, 120 | Entries; characters per entry; digest days listed |

**Reading safely.** Reuse the open-feed helpers instead of copying them:
`from graph import JS_RESERVED, _feed_entries, _feed_open, _plain, _plain_dir`.

- The folder is used only if it is set, absolute, not a UNC path (`\\` or `//` prefix: decide from the text,
  before anything touches the path) and a plain directory (`_plain_dir`). Otherwise the feature is off.
- `enabled()` is true only when the folder is usable and at least one month file holds a valid row. Look
  through the cache, newest month first, and stop at the first month that has a row.
- Month files: `_feed_entries(root, dirs=False)`, names matching `^\d{4}-(0[1-9]|1[0-2])\.jsonl$`, sorted
  newest first, at most `MONTHS_MAX`.
- Before using a cached month, `os.lstat` the file: it must be plain, regular and have one hard link; the cache
  key is `(st_mtime_ns, st_size)`. Open a changed file with `_feed_open` (checked before and after opening),
  seek to `max(0, size - FILE_BYTES_MAX)`, read once, drop the partial first line if the read did not start
  at 0.
- Split on `b"\n"`, keeping each line's byte offset in the file. Skip lines longer than `LINE_BYTES_MAX`.
  Decode with `errors="replace"`; `json.loads` inside `except (ValueError, RecursionError)`.
- `digest/` must be a plain directory; the changelog and digests are opened with `_feed_open`.

**Cleaning text.** One helper for every string that comes from a file: not a `str` → `None`; cut to twice the
cap; replace control characters, line and paragraph separators and bidirectional controls
(`[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]`) with a space; drop lone surrogates
(`.encode("utf-8", "replace").decode("utf-8")`); strip; cut to the cap, ending in `…` when cut; empty → `None`.
After this every string can be JSON-encoded and UTF-8 encoded without error.

**Rows.** Each kept row is an immutable record: `minute` (whole minutes since 1970-01-01T00:00, wall clock),
`off` (byte offset of its line), `ts` (16 characters), `kind`, `tally`, `major`, `small`, `state`, `cls`
(`state_class(state)` or `None`), `lines` (a tuple), `cut`. A row's id is `"<file stem>:<off>"`, for example
`2026-01:48213`: unique, and stable while the file is only appended to. A month's rows are sorted by
`(minute, off)`, cut to the newest `ROWS_PER_MONTH_MAX`, and stored with per-day totals
`{day: {kind: [n, majors, smalls]}}`. The per-day totals are kept for every month (they are tiny) even after
the month's rows leave the cache, keyed by the same `(mtime_ns, size)`.

All cache access happens under one `threading.Lock`; queries then work on the immutable month objects outside
the lock.

**State class.** Lower-case the text, take its words (`[a-z']+`, first 120 characters), skip up to three
leading filler words (`still`, `it's`, `its`, `it`, `is`, `now`, `again`, `currently`, `just`), and look the
next word up:

| Class | Words |
|---|---|
| `working` | running working active busy started starting resumed restarted progressing building testing |
| `done` | done finished complete completed passed merged shipped ok succeeded clean |
| `idle` | paused stopped idle waiting sleeping queued halted parked quiet standby |
| `blocked` | needs blocked stuck failed failing error errored crashed broken down |
| `other` | anything else |

**Window.** `end = until or now + 1 minute`; `start = since or end - WINDOW_DAYS_MAX days`; if the window is
longer than `WINDOW_DAYS_MAX` days, move `start` up and report `clamped: true`. Only month files whose stem is
between the two bounds' `YYYY-MM` are read. An empty window is not an error: it gives zero rows.

**Filter pipeline** (shared by `query` and `series`):

1. `base` = rows in the window; with `major`, only rows with `major > 0`; with `kind == "ds"`, only rows with a
   state.
2. With `grep`: one `grep_texts(pattern, ["\n".join(r.lines) for r in base])` call; `base` becomes the hits.
   On `"slow"`, `base` becomes empty and the response carries `"grep": "slow"`.
3. `facets` = `base`. The per-kind summary, the series lanes and the state summary are computed from it, so
   choosing one kind does not empty the others.
4. `listed` = `facets` narrowed to `kind` when `kind` is a real kind. The totals, per-day totals and rows come
   from it.

### 5.3 Routes

All answer JSON with the existing `_send` headers. When the feature is off, each of the four routes answers
`200 {"enabled": false}`. Errors are `{"error": "<fixed text>"}` and never echo input: `400` for a bad value
(`"bad since"`, `"bad kind"`, `"bad pattern"`, ...), `403` for `grep` without the header, `404` for an unknown
route or a missing digest, `500 {"error": "check log unavailable"}` if anything raises.

Parse the query with `parse_qs(query, max_num_fields=20)` (a `ValueError` is a `400`); take the first value of
each known name; refuse a value longer than `PARAM_MAX`; ignore unknown names.

| Parameter | Routes | Accepted |
|---|---|---|
| `kind` | list, series | `ds` or `[a-z0-9][a-z0-9_-]{0,23}` |
| `since`, `until` | list, series | `\d{1,5}[hd]`, `YYYY-MM-DD`, `YYYY-MM-DDTHH:MM`, `YYYY-MM-DDTHH:MM:SS` |
| `major` | list, series | `1` or `0` |
| `grep` | list, series | 1 to 200 characters; the request must carry the header `X-Agent-Dash: checks` |
| `limit` | list | 0 to 500, default 200; 0 gives the summary without rows |
| `before` | list | A row id (`\d{4}-\d{2}:\d{1,12}`): only rows older than that row. An id that is no longer found is `400 "stale cursor"` |
| `bucket` | series | `auto` (default), `10m`, `30m`, `1h`, `6h`, `1d` |
| `day` | notes | `YYYY-MM-DD`, a real date |

**`GET /api/checks`** (the list and its summary). Rows are newest first, ordered by `(minute, stem, off)`.

```json
{
  "enabled": true,
  "now": "2026-01-15T09:30",
  "window": {"since": "2026-01-14T09:30", "until": "2026-01-15T09:31", "clamped": false},
  "total": 277, "majors": 34, "smalls": 12, "majorRows": 9,
  "days": [{"day": "2026-01-15", "n": 120, "majors": 1, "smalls": 3}],
  "kinds": [
    {"kind": "scan", "n": 24, "majors": 0, "smalls": 9, "majorRows": 0,
     "last": {"ts": "2026-01-15T09:22", "major": 0, "small": 1},
     "spark": [1, 1, 1, "... 24 counts"], "sev": [0, 1, 0, "... 24 values: 0 quiet, 1 small, 2 major"]}
  ],
  "states": {"n": 96, "byClass": {"working": 60, "done": 30, "idle": 6},
             "last": {"ts": "2026-01-15T09:20", "cls": "working", "text": "running. Step 3 of 9."}},
  "rows": [
    {"id": "2026-01:48213", "ts": "2026-01-15T09:22", "kind": "scan", "tally": "0 major, 1 small",
     "major": 0, "small": 1, "state": null, "cls": null,
     "lines": ["Scanner check 09:22 - 0 major, 1 small", "Agents: 2 active, 3 idle", "No change."], "cut": 0}
  ],
  "more": true, "next": "2026-01:31007",
  "grep": null
}
```

- `total`, `majors` (sum of `major`), `smalls`, `majorRows` (rows with `major > 0`) and `days` (newest first)
  describe `listed`.
- `kinds` describes `facets`: the `KINDS_MAX` kinds with the most rows, sorted by name, then one `other` entry
  if any are left. The name `other` is reserved for that entry: rows whose kind is literally `other` are always
  counted there. `spark` and `sev` split the window into `SPARK_SLOTS` equal slots.
- `states` describes the rows of `facets` that have a state; it is `null` when there are none.
- `next` is the id of the last row returned (pass it as `before`), `null` when `more` is false.
- `grep` is `null`, `"ok"` or `"slow"`.

**`GET /api/checks/series`** (the timeline). Buckets are aligned to the wall clock (multiples of the bucket
size from midnight). `auto` is the smallest allowed size that needs at most `BUCKETS_AUTO` buckets (6 h and
24 h → 10 m, 3 d → 30 m, 7 d → 1 h, 30 d → 6 h, 100 d → 1 d). A requested size that would need more than
`BUCKETS_MAX` buckets is replaced by the smallest that fits, with `coarsened: true`.

```json
{
  "enabled": true, "now": "2026-01-15T09:30",
  "window": {"since": "2026-01-14T09:30", "until": "2026-01-15T09:31", "clamped": false},
  "bucket": {"minutes": 10, "requested": "auto", "coarsened": false, "start": "2026-01-14T09:30", "count": 145},
  "kinds": ["codex", "guard", "scan"],
  "n": [[1, 1, 0, "... one count per bucket"], ["..."], ["..."]],
  "majors": [["..."], ["..."], ["..."]],
  "smalls": [["..."], ["..."], ["..."]],
  "state": {"cls": [null, "working", "working", "blocked", "..."], "n": [0, 1, 1, 2, "..."],
            "text": [null, "running. Step 3 of 9.", "..."]},
  "grep": null
}
```

`n`, `majors` and `smalls` hold one dense array per entry of `kinds` (same order; `other` last when present).
`state` is `null` when no row in `facets` has a state. A bucket's class is `blocked` if any of its state rows is
`blocked`, otherwise the class of its newest state row; `text` is the newest state row's text.

**`GET /api/checks/days`** (the day strip). No parameters. Per-day totals for the last `DAYS_MAX` calendar days
(today and the 399 days before it, so at most 14 month files), oldest first, only for days that have rows, with
arrays in the order of `kinds`. It parses a month file only when that month's totals are not cached yet, and a
month parsed only for its totals is not put in the row cache, so the day strip never evicts the months the list
is using. It ignores every filter by design (the same numbers as `checklog.py stats`).

```json
{"enabled": true, "now": "2026-01-15T09:30", "first": "2025-12-20", "last": "2026-01-15",
 "kinds": ["codex", "guard", "scan"],
 "days": [{"day": "2026-01-15", "n": [60, 80, 26], "majors": [0, 0, 0], "smalls": [3, 0, 9]}]}
```

**`GET /api/checks/notes`**. Without `day`: the changelog's entries, newest first, and the days that have a
digest, newest first. With `day`: that digest's text. Plain text only; nothing is rendered as markup and
nothing is marked read.

```json
{"enabled": true, "changelog": [{"at": "2026-01-10 18:38", "text": "- New database.\n- Row fields: ..."}],
 "digests": ["2026-01-15", "2026-01-14"]}
{"enabled": true, "day": "2026-01-15", "text": "# Checks 2026-01-15\n...", "cut": false}
```

The digest path is built only from the validated `day` (`root / "digest" / f"{day}.md"`), never from data.
For this one route, text keeps its line breaks: clean it line by line and join with `\n`.

### 5.4 Search in a child process

The server process never compiles or runs the caller's pattern. `grep_texts` starts
`[sys.executable, "-I", "-S", "-c", _GREP_CHILD]` with `subprocess.run(..., input=payload,
capture_output=True, timeout=GREP_TIMEOUT_S, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))`, where
`payload` is one `json.dumps` line for the pattern followed by one per text, each ending in `"\n"`, UTF-8
encoded. This exact child source was tried on Windows (about 70 ms per call, 150 ms for 35,000 rows):

```python
_GREP_CHILD = """
import json, re, sys
src = sys.stdin.buffer
try:
    rx = re.compile(json.loads(src.readline()), re.I)
except (re.error, ValueError, RecursionError, OverflowError):
    sys.exit(2)
sys.stdout.write(json.dumps([i for i, line in enumerate(src) if rx.search(json.loads(line))]))
"""
```

Exit code 2 → `(None, "bad")` → `400 "bad pattern"`. `subprocess.TimeoutExpired` (the child is already
killed) → `(None, "slow")`. No `sys.executable`, or the child cannot start → `(None, "off")` →
`400 "search unavailable"`. Hold a module-level lock around the call so only one search child runs at a time.

`handle` refuses `grep` with `403 {"error": "search needs the page's header"}` unless `marker == "checks"`.
A page on another site cannot send a custom header without a CORS preflight, which this server never answers,
so no web page can make the server start search children.

### 5.5 `server.py`

- `import checks`
- `STATIC`: add `"/checklog.js"` and `"/checklog-panel.js"` (same content type as the other scripts).
- In `do_GET`, before the `STATIC` branch:

```python
elif route == "/api/checks" or route.startswith("/api/checks/"):
    code, payload = checks.handle(route, query, self.headers.get("X-Agent-Dash"))
    self._send(code, JSON, json.dumps(payload, ensure_ascii=False).encode("utf-8"))
```

- Mention `/api/checks` in the module docstring.

## 6. Page files and hooks

| File | Change |
|---|---|
| `checklog.js` (new, about 300 lines) | Pure rules, exported as `window.CheckLog` and `module.exports`, in the same wrapper as `filters.js` |
| `checklog-panel.js` (new, about 700 lines) | The window: builds DOM, fetches, draws. Exports `window.CheckLogPanel` |
| `index.html` | (a) add `#checklog-panel` to the 8-Bit selector list (the rule that starts `:root[data-theme="8bit"] header,`) and to the Paper/Ink `:is(...)` list (the rule that ends in `box-shadow: var(--hard-shadow)`); (b) one CSS block, delimited by `/* ---- Check-log browser ... */`, placed just before the `body.watch` rules, holding its own `@media (max-width: 720px)` part; (c) `<script src="checklog.js"></script><script src="checklog-panel.js"></script>` after `plane.js`; (d) after the `PlaneView.init` block: `if (window.CheckLogPanel && !isWatchPage()) CheckLogPanel.init();` |
| `plane.js` | Step 7 only: two methods on `window.PlaneView` (below) |

The page must stay silent with an older server: if the scripts or the API answer 404, nothing shows and nothing
throws.

`plane.js`, added next to `_labels()`:

```js
// For other page modules. The one agent on the plane whose session id starts with this text (8 to 64 characters),
// or null when none or more than one does. "codex:<uuid>" and "sub:agent-<hex>" match on the part after the prefix.
findAgent(prefix) {
  const p = String(prefix || "").toLowerCase();
  if (p.length < 8 || p.length > 64) return null;
  let hit = null;
  for (const n of nodes.values()) {
    if (!isAgent(n) || !onPlane(n)) continue;
    const session = String(n.id).toLowerCase().split(":").pop().replace(/^agent-/, "");
    if (!session.startsWith(p)) continue;
    if (hit) return null;
    hit = n;
  }
  return hit ? { id: hit.id, name: hit.name || hit.label || hit.id } : null;
},
// Select an agent on the plane and centre the camera on it; false when it is not on the plane.
focusAgent(id) {
  const n = nodes.get(id);
  if (!n || !isAgent(n) || !onPlane(n)) return false;
  selectAgent(n);
  centerNode(n);
  return true;
},
```

## 7. `checklog.js`: the rules

No DOM, no clock, no `Date` parsing of strings (time maths goes through `Date.UTC` on the parsed numbers, so
tests give the same result in every time zone). Every function accepts junk without throwing.

| Function | Rule |
|---|---|
| `RANGES`, `METRICS`, `BUCKETS` | `["6h","24h","3d","7d","30d"]`, `["checks","majors","smalls"]`, `["auto","10m","30m","1h","6h","1d"]` |
| `defaultPrefs()` | `{v: 1, open: false, geo: {x: null, y: null, w: null, h: null}, range: "24h", kind: "", major: false, fold: true, graphs: false, metric: "checks", bucket: "auto", notes: false}` |
| `normalizePrefs(value)`, `parsePrefs(text)`, `serializePrefs(prefs)` | Any value becomes a whole valid prefs object, as `normalizeView` does in `filters.js`: unknown fields dropped, enums checked, `kind` must be `ds` or match the kind pattern, `geo` numbers finite, rounded, 0 to 20,000, else `null` |
| `windowOf(view, withPick)` | `{since, until}` for a request. In order: `view.pick` (`{since, until}` time stamps, only when `withPick`), `view.day` (`{from, to}` days → `since=from`, `until=to`), else `since=view.range` |
| `queryString(params)` | Non-empty values, URI-encoded, in the fixed order `since, until, kind, major, grep, bucket, limit, before, day` |
| `minuteOf(ts)`, `tsOf(minute)` | Wall-clock minutes since 1970-01-01T00:00 and back; `null` for a malformed stamp |
| `fmtClock(ts)`, `fmtDay(day, today)`, `fmtWhen(ts, now)`, `fmtSpan(since, until)` | `09:22`; `Thu 15 Jan` (with the year when it differs from today's); the clock alone when on today's date, else `15 Jan 09:22`; `09:20–09:30` or `14 Jan 22:00 – 15 Jan 04:00`. English names from a table in the file |
| `severity(majors, smalls)` | `"major"`, `"small"` or `"quiet"` |
| `foldKey(row)`, `foldRuns(rows, enabled)` | See below |
| `groupDays(entries)` | `[{day, entries}]`, order kept |
| `mergeRows(fresh, loaded)`, `countNew(fresh, shownNewestId)` | A refreshed first page followed by the older rows already loaded, without duplicates (by id); how many rows of the fresh page are newer than the newest one shown |
| `barLayout(count, width)` | `slot = width / count`; `gap = slot >= 6 ? 2 : slot >= 3 ? 1 : 0`; `bar = min(24, max(1, floor(slot - gap)))` |
| `heatStep(value, max)` | 0 for no value, else `1 + min(4, floor(4 * value / max))` |
| `axisTicks(startMinute, sizeMinutes, count, maxLabels)` | The smallest step of 30 m, 1 h, 2 h, 3 h, 6 h, 12 h, 1 d, 2 d, 7 d, 14 d, 30 d that gives at most `maxLabels` ticks at wall-clock multiples; `[{at (in buckets, may be fractional), label}]`; the label is the clock, or the date at midnight and for steps of a day or more |
| `bandRuns(classes)` | `[{cls, from, to}]`: equal neighbours merged; one empty bucket between two buckets of the same class is bridged |
| `pickCovers(pick, bucketStartMinute, sizeMinutes)` | Whether a bucket lies inside a picked time span |
| `agentTokens(text)`, `splitByTokens(text, tokens)` | Up to 6 distinct tokens that are 8 hex digits or a full UUID, on word boundaries (so nothing inside a 40-digit hash matches); the text cut into `[{text, token}]` pieces |
| `placePanel(geo, box)` | See section 9.1 |
| `clip(text, n)` | At most `n` characters, ending in `…` when cut |

**Folding.** Rows arrive newest first. A row may join the open run of its kind when folding is on, the row has
no major finding, it is on the same day as the run, and its key equals the run's key. The key is
`kind`, `major`, `small`, `tally`, the first line with every digit run replaced by `#`, and the remaining lines
joined, so two checks that differ only in the time in their first line fold together.

```js
function foldRuns(rows, enabled) {
  const out = [], open = new Map();              // kind -> the run a later row of that kind may join
  for (const row of rows) {
    const key = foldKey(row), day = String(row.ts).slice(0, 10), run = open.get(row.kind);
    if (enabled && run && !row.major && run.key === key && run.day === day) { run.rows.push(row); continue; }
    const entry = { key, day, rows: [row] };
    out.push(entry);
    if (row.major) open.delete(row.kind); else open.set(row.kind, entry);   // a major row always stands alone
  }
  return out;                                    // an entry with one row is a plain row
}
```

Tried on a real log: a day of 277 rows folds to 125 entries, a quiet day of 24 rows to 1.

## 8. `checklog-panel.js`: the window

One closure, in three layers, so a section or a chart can be added or removed without touching the others.

1. **Shell.** Builds `<section id="checklog-panel">`, inserts it right after `#plane-hint` (after the canvas if
   there is no hint), and owns the title bar, collapse and expand, placement, drag, resize, saved preferences
   (`localStorage` key `agent-dashboard-checklog`, always inside `try`/`catch`), fetching and the refresh timer.
2. **Sections**, in order: `summary`, `filters`, `graphs`, `list`, `notes`. Each is an object
   `{ id, build(ctx) → element, update(ctx, what) }`, kept in one array. `what` names what changed: `"status"`,
   `"list"`, `"series"`, `"days"`, `"notes"`, `"view"`.
3. **Charts**, inside the graphs section: `timeline` and `dayStrip`, each
   `{ id, needs: "series" | "days", draw(host, data, ctx) }`, kept in one array.

`ctx` gives sections what they need and nothing else: `view` (range, day, pick, kind, major, grep, fold, metric,
bucket), `data` (the last cleaned payload of each request), `set(patch)` (change the view, save, refetch what
depends on it), and `plane` / `filters` (`window.PlaneView` / `window.PlaneFilters`, looked up when used, both
optional).

**Requests.** Every request sends `cache: "no-store"` and the header `X-Agent-Dash: checks`. A newer request of
the same type aborts the older one (`AbortController`), and a late answer is dropped.

| Request | When |
|---|---|
| status: `/api/checks?since=24h&limit=0` | At start, then every 60 s. Feeds the chip. `enabled !== true` or any failure at start: the window stays hidden and the probe repeats every 5 minutes |
| list: `/api/checks?<window with pick>&<filters>&limit=200` | While expanded: on open, on a view change, every 60 s. **Load older** adds `before=<next>` |
| series: `/api/checks/series?<window without pick>&<filters>&bucket=<bucket>` | Only while the window is expanded and **Graphs** is open: on open, on a view change, every 60 s |
| days: `/api/checks/days` | Only while the window is expanded and **Graphs** is open; at most once every 5 minutes |
| notes: `/api/checks/notes` (and `?day=`) | Only when **Notes** is opened, or a digest day is clicked |

The summary strip is fed by the list request made without a pick (keep that payload while a pick is active).
Timers do nothing while `document.hidden`; on `visibilitychange` back to visible, refresh if the last one is
older than 60 s. Typing in the search box waits 350 ms. No `requestAnimationFrame`: redraw after a resize with
a 50 ms `setTimeout`, because a hidden tab gets no animation frames.

Before use, every payload goes through a cleaner: numbers finite and not negative, strings cut, arrays cut to
the server's bounds, a class name looked up in a fixed table. Data never becomes a CSS class, a selector or an
object key (kinds live in arrays and `Map`s).

`window.CheckLogPanel` is `{ init(options), _refresh(), _state() }`. `_refresh()` refetches now, even in a
hidden tab, and returns a promise; `_state()` returns `{enabled, open, view, counts}`. Both exist for automated
checks, like `PlaneView._settle`.

## 9. UI

### 9.1 Place, layer, size

The window is `position: absolute` inside `#plane-wrap` (which clips it), with no `z-index`, inserted right
after `#plane-hint`. Measured at a 1440 × 900 viewport: the plane is 1416 × 608, the Waits window covers x 11 to
341, the camera buttons x 957 to 1405 and y 11 to 46, Closed and Ships sit at the bottom corners.

`CheckLog.placePanel(geo, box)` decides everything. `geo` is the saved `{x, y, w, h}` (each `null` until the
user drags or resizes). `box` is `{W, H, narrow, collapsed, chipW, cam: {left, bottom} | null, flowW}`: the
plane's size, whether the viewport matches `(max-width: 720px)`, whether the window is collapsed and how wide
the chip is, the camera buttons' left and bottom edges, and the flow panel's width (0 when hidden).

```
EDGE = 10, BOTTOM = 34, ANCHOR_X = 350, DEF_W = 520, MIN_W = 360, MIN_H = 160
if narrow: return null                                  (the CSS of section 9.10 places it)
right = W - EDGE - flowW
w     = clamp(geo.w ?? DEF_W, MIN_W, max(MIN_W, W - 2 * EDGE))
need  = collapsed ? chipW : MIN_W                       the least room it needs
auto  = geo.x == null
if auto:                                                beside Waits, or as far right as there is room
    x = ANCHOR_X + need <= right ? ANCHOR_X : max(EDGE, right - need)
    y = EDGE
else:                                                   the user's place, kept reachable
    x = clamp(geo.x, 0, max(0, W - 80));  y = clamp(geo.y, 0, max(0, H - 40))
if not collapsed and x + w > right: w = max(MIN_W, right - x)      (narrower beside the flow panel; not saved)
size  = collapsed ? chipW : w
if auto and cam and x + size > cam.left - 8: y = cam.bottom + 8    (below the camera buttons, not under them)
availH = max(MIN_H, H - y - BOTTOM)
h      = geo.h == null ? null : clamp(geo.h, MIN_H, availH)
maxH   = geo.h == null ? min(availH, max(360, round(0.62 * H))) : availH
return {x, y, w, h, maxH}
```

Worked cases, all with nothing saved (use them as tests):

| `W` × `H` | `cam.left`, `cam.bottom` | `flowW` | State | Result |
|---|---|---|---|---|
| 1416 × 608 | 957, 46 | 0 | collapsed, `chipW` 230 | `x` 350, `y` 10 |
| 1416 × 608 | 957, 46 | 0 | expanded | `x` 350, `y` 10, `w` 520, `h` null, `maxH` 377 |
| 1416 × 608 | 957, 46 | 380 | expanded | `x` 350, `y` 10, `w` 520 |
| 1076 × 520 | 618, 46 | 0 | expanded | `x` 350, `y` 54, `w` 520, `maxH` 360 |
| 1076 × 520 | 618, 46 | 380 | expanded | `x` 326, `y` 54, `w` 360 |

The shell applies the result as inline `left`, `top`, `width` (expanded only), `height` (`auto` when `h` is
null) and `max-height`, and calls it again when the plane resizes (`ResizeObserver` on `#plane-wrap`), when
`#flow-panel` gains or loses `hidden` (`MutationObserver`), and after a toggle, a drag or a resize.

- **Drag.** `pointerdown` on the title bar captures the pointer. Once it has moved more than 4 px, the window
  follows it, and on release `{x, y}` is saved and the click does not toggle. Without movement, a click on the
  title button toggles. Double-click on the bar (not on a button) clears the saved place and size.
- **Resize.** A 14 px grip in the bottom-right corner, drawn like the page's resizer (the two diagonal ticks of
  `::-webkit-resizer`, in `--scroll-thumb`). Dragging it sets `w` and `h` within the limits above and saves
  them.
- With no saved height the window is as tall as its content, up to `maxH`. It never shows a block of empty
  space.

### 9.2 Collapsed: the chip

One row, 30 px high, about 230 px wide:

```
▸ CHECKS  ■ ■ □   09:22 · 0 major in 24h
```

- Caret and title are one `<button aria-expanded>`, styled like `.fold-bar` (12 px, upper case, letter-spacing
  .04em).
- One 9 px square per kind, from the status request, sorted by name: filled `--cl-major` when the kind's newest
  check has a major finding, filled `--cl-small` when it has only small ones, otherwise hollow with a `--muted`
  border. `title`: `scan · newest 09:22 · quiet`.
- Status text, 12 px: `<newest check, fmtWhen> · <majorRows> major in 24h`, or `no checks in 24h`. When
  `majorRows > 0` the text is a button, preceded by a filled `--cl-major` square, that expands the window with
  **Major only** on and the range at 24h. On a failed refresh the text reads `offline` and the last data stays.

### 9.3 Expanded: anatomy

Default 520 px wide. Base text 13 px with line-height 1.45; labels and captions 12 px; nothing smaller.

```
┌────────────────────────────────────────────────────────────────────┐
│ ▾ CHECKS  ■ ■ □   09:22 · 0 major in 24h                        ↻  │  title bar, 30 px, drag handle
├────────────────────────────────────────────────────────────────────┤
│ ┌ CODEX     97 ┐ ┌ GUARD    122 ┐ ┌ SCAN      24 ┐ ┌ STATE     96 ┐ │  summary strip, 48 px cells
│ │ ▂▃▃▃▃▃▃▃▃▃▃▃ │ │ ▃▃▃▃▃▃▃▃▃▃▃▃ │ │ ▁ ▁ ▁ ▁ ▁ ▁ ▁│ │ ■ running    │ │
│ └──────────────┘ └──────────────┘ └──────────────┘ └──────────────┘ │
│ [6h|24h|3d|7d|30d] [Major only] [Fold repeats] [search (regex)    ] │  filter row
├────────────────────────────────────────────────────────────────────┤  scrolls from here down
│ ▸ GRAPHS                                                            │
│ 243 checks · 0 majors · 14 smalls                    [3 new ↑]      │  list header
│ THU 15 JAN · 120 CHECKS                                             │  day header, sticky
│ 09:22  GUARD  ×11 from 07:42   0 problems                           │  a folded run
│ 09:20  CODEX  0 major, 0 small | no new calls          ■ running    │  a check
│ 09:02  SCAN   0 major, 1 small                          1 small     │  a check, expanded:
│   │ Scanner check 09:02 - 0 major, 1 small                          │
│   │ Agents: 2 active, 3 idle                                        │
│   │ No change.                                                      │
│ [Load older]                                                        │
│ ▸ NOTES                                                             │
└──────────────────────────────────────────────────────────────────◢─┘
```

The title bar, summary strip and filter row do not scroll. Everything below is one scroll area (`flex: 1`,
`min-height: 0`, `overflow-y: auto`); there are no nested scrollbars except the digest text (9.8).

### 9.4 Summary strip

A wrapping flex row of toggle buttons (`aria-pressed`), each `flex: 1 1 112px`, 6 px by 8 px padding, 1 px
`--line` border.

- **Kind cell.** Line 1: the kind (12 px, upper case, `--muted`, cut with an ellipsis) and its count for the
  current window (13 px, weight 600, tabular figures). Line 2: a sparkline, a fixed 96 × 18 px inline SVG of
  the 24 slots (3 px bar, 1 px gap), heights scaled to that cell's own tallest slot (minimum 2 px for a slot
  with rows), each bar in its slot's severity colour. A text badge `3 major` follows the count when
  `majorRows > 0`. `aria-label`: `scan: 24 checks, 0 with major findings`. The left edge carries a 3 px stripe:
  when `PlaneFilters.servedRuntime(kind)` returns a colour (the kind names a runtime that is on the plane, such
  as `codex`), the stripe takes it (set as a custom property; it is already validated as `#rrggbb`), otherwise
  the stripe is `--line`.
- **State cell**, only when `states` is not null. Line 1: `STATE` and `states.n`. Line 2: a 9 px square in the
  newest state's class colour and the class word (`needs you`, `running`, `paused`, `done`, `other`).
- Clicking a kind cell sets `kind` to it, or clears it when it is already set. The State cell does the same
  with `ds`. While one is chosen, the others are drawn at 60% opacity. The `other` cell (more than six kinds)
  is not a button: it only shows its numbers.

### 9.5 Filter row

One row above everything it scopes; it wraps when narrow. Buttons are 13 px with 2 px by 8 px padding.

- **Range**: a `.pf-seg` group of `6h 24h 3d 7d 30d` (reusing that class gives the right pressed style in every
  theme). When a day or a span of days was chosen on the day strip, no preset is pressed and a chip follows:
  `Thu 15 Jan ✕` or `12 – 15 Jan ✕`; `✕` or any preset clears it.
- **Major only** and **Fold repeats**: toggle buttons.
- **Search**: `<input type="search" maxlength="200" spellcheck="false" autocomplete="off" placeholder="search (regex)">`,
  `flex: 1 1 120px`, on `--glass` with a `--line` border. Same meaning as `checklog.py find --grep`. On
  `400 "bad pattern"` the input gets `aria-invalid="true"` and a `--cl-major` outline, the list header reads
  `bad pattern`, and the previous rows stay, dimmed. On `"grep": "slow"` the header reads
  `search timed out: narrow the range or simplify the pattern`. The search text is not saved.

The range, kind, **Major only** and search scope the summary strip, the timeline and the list alike, so their
numbers agree. The bucket size and the metric are not filters; they sit in the Graphs bar.

### 9.6 Graphs

A fold bar like the page's others (`.fold-bar`, `.fold-caret`): `▸ GRAPHS`. Closed by default. Opening it
makes the series and days requests and builds the SVG; closing it removes the SVG and stops those requests.
When open, the bar's right side holds two `.pf-seg` groups: **Metric** `Checks | Majors | Smalls` and
**Bucket** `Auto | 10m | 30m | 1h | 6h | 1d` (they wrap to a second line when there is no room).

**Timeline** (from the series request). One inline SVG as wide as the scroll area, sized in pixels (no
scaling), built with `createElementNS`, coloured only through CSS classes that use theme variables, so a theme
switch needs no redraw.

```
 codex │ ▂▂▂▂▂▂▂▂ ■▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂    lane: flags above, bars below
 guard │ ▂▂▂▂▂▂▂▂ ▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂▂
  scan │ ▂     ▂     ▂    ▬▂     ▂     ▂     ▂     ▂     ▂     ▂     ▂
 needs │                               ▬▬                                  state rows: one per class present
running│ ▬▬▬▬▬▬   ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬    ▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬▬
  done │       ▬▬▬                                              ▬▬▬▬▬▬
       └ 12:00       18:00       15 Jan      06:00
 Checks per 10 min · tallest bar 2 · click a column to list it              readout, two lines
 ■ major   ▬ small
```

- **Layout.** Left gutter 64 px with right-aligned 12 px `--muted` labels (`clip(kind, 8)`, full name in a
  `<title>`). One lane per kind in the server's order, 30 px each: a 6 px flag row over a 22 px bar area and
  2 px of air. A 4 px gap, then one 14 px row per state class that occurs in the window, in the fixed order
  `blocked, working, idle, done, other`, labelled `needs, running, paused, done, other`. Then an 18 px axis
  row: a 1 px solid `--line` baseline and at most 6 tick labels from `axisTicks`.
- **Bars.** One per bucket and kind, from `barLayout`, standing on the lane's baseline, with height in
  proportion to the value over the largest value of the chosen metric in any lane (one scale for all lanes; at
  least 2 px when the value is above zero). Square ends. Fill by metric: Checks `--cl-quiet` at 60% opacity,
  Majors `--cl-major`, Smalls `--cl-small`.
- **Flags** (Checks metric only), in the flag row over the bucket: a filled 5 × 5 px `--cl-major` square when
  the bucket has a major finding, otherwise a 5 × 2 px `--cl-small` dash when it has a small one. The shape
  carries the meaning without colour.
- **State bands.** From `bandRuns`: 8 px high rectangles centred in the row of their class, filled with the
  class's own token.
- **Chosen kind.** With a real kind chosen, the other lanes are drawn at 35% opacity.
- **Readout.** Two 12 px lines under the SVG, always present so nothing jumps. Idle: line 1
  `Checks per 10 min · tallest bar 2 · click a column to list it`, with `(10m is too fine for this range)`
  appended when the server coarsened the bucket; line 2 the legend `■ major  ▬ small`. On hover or keyboard
  focus of a column: line 1 `Thu 15 Jan 09:20–09:30 · 13 checks · 1 major · 3 small · codex 6 · guard 6 · scan 1`,
  with the count first; line 2 `state running: ` followed by the bucket's state text, cut to one line. There is
  no floating tooltip.
- **Hover and click.** The whole column under the pointer (all lanes) gets a `--chip` background. A click
  **picks** it: the list then shows only that time span. The pick is kept as two time stamps
  (`{since, until}`), so it survives the window sliding forward. Picked columns have a `--chip` background with
  a 1 px `--accent` outline. Shift-click extends the pick from the first column picked. Clicking a picked
  column, pressing Escape in the chart, or the chip in the list header clears it. A pick never changes the
  timeline or the summary strip; it only narrows the list. Changing the range, the day or the bucket clears it.
- **Keyboard.** The chart is one focusable group (`tabindex="0"`, `role="group"`, an `aria-label` that says
  what it shows). Left and Right move the active column, Home and End jump, Enter or Space picks, Escape clears.
  The readout has `role="status"`.

**Day strip** (from the days request), under the timeline.

```
                                             ▢▢▣▣▢▢▢▣▣▣▢▣▣▣    one cell per day, newest at the right
                                             Dec        Jan
 Days · checks per day · less ▢▢▢▢▢ more · click a day to open it
```

- One cell per calendar day from the first day with rows to today, newest at the right edge, right-aligned.
  Cell width `clamp(4, floor(width / days), 24)` px with a 1 px gap, height 20 px. When they do not all fit,
  the newest that fit are shown.
- Fill: `--chip` for a day without rows, otherwise `--accent` at one of five opacities (.18, .36, .56, .78, 1)
  from `heatStep` of the chosen metric, for the chosen kind when one is chosen. One hue, more is stronger. A
  day with a major finding has a 2 px `--cl-major` line on its top edge (except in the Majors metric).
- A 2 px `--accent` line under the cells marks the days the current window covers.
- Month names (12 px, `--muted`) under the first cell of each month.
- Readout, one 12 px line. Idle: `Days · checks per day · less ▢▢▢▢▢ more · click a day to open it`, plus
  `· search and Major only do not apply here` while either is on. On hover or focus:
  `Thu 15 Jan · 277 checks · 34 majors · 12 smalls · codex 120 · guard 130 · scan 27`.
- A click sets the window to that day (`since` and `until` both that date); shift-click spans from the first
  day clicked (at most 100 days). Same keyboard model as the timeline.

### 9.7 List

- **Header**, 12 px: `243 checks · 0 majors · 14 smalls` for the rows the list covers; then, when set, the pick
  chip `09:20–09:30 ✕`; then, when a refresh brought newer rows while the list was scrolled down, a button
  `3 new ↑` that shows them and scrolls to the top. When the list is at the top, a refresh updates it in place.
  A refresh never moves the scroll position and never closes an opened row.
- **Day header**, sticky under the list header, on `--drawer`: `THU 15 JAN · 120 CHECKS · 1 MAJOR` (12 px,
  upper case, `--muted`), from the response's `days`.
- **Check** (one row, 26 px, a `role="button"` with `aria-expanded`, `tabindex="0"`, Enter and Space toggle):
  a grid of time (44 px, tabular figures), kind (56 px, 12 px upper case, ellipsis, with the same 3 px stripe
  as its summary cell), tally (the rest, one line, ellipsis), badges. Badges are bordered, square, 12 px:
  `2 major` with a `--cl-major` border, `4 small` with a `--cl-small` border, and for a row with a state a
  9 px square in the class colour with the class word. Hover gives a `--chip` background.
- **Opened check**: under the row, a block with 12 px left padding and a 2 px `--line` left rule holding each
  line of `lines` as its own `div` (13 px, `white-space: pre-wrap`, `overflow-wrap: anywhere`, selectable), the
  first line in `--muted`. If `cut > 0`, a last line `… 12 more lines not shown` in `--muted`.
- **Folded run** (an entry with two or more rows): the same grid, showing the newest row's time, the kind, a
  chip `×11 from 07:42`, and the tally. Opening it lists its rows, indented 12 px, each a normal check row that
  opens in turn. That is the nesting: day → run → check → lines.
- **Agent links** (step 7): when a line is rendered, each token from `agentTokens` for which
  `PlaneView.findAgent(token)` returns an agent becomes a small inline button with the token as its text
  (`title`: `Show <name> on the plane`) that calls `PlaneView.focusAgent(id)`. Every other token stays plain
  text. Build the line from `splitByTokens` with text nodes.
- **Footer**: a **Load older** button while `more` is true; otherwise the 12 px `--muted` line `start of range`.
  With no rows at all: one line, `No checks match.`, and the window shrinks to fit it. If **Load older** answers
  `400` (the cursor's row is gone because the file was replaced), load the first page again.
- While a list request is in flight the list is drawn at 60% opacity; nothing is replaced by a placeholder.

### 9.8 Notes

A fold bar: `▸ NOTES`. Closed by default; the notes request is made when it opens.

- **Changelog**: each entry as its time (12 px, `--muted`) over its text (13 px, `pre-wrap`).
- **Digests**: a wrapping row of day buttons. Clicking one loads that digest and shows it under the row in a
  block with `max-height: 240px; overflow: auto; white-space: pre-wrap`, on `--glass` with a `--line` border.
- With neither a changelog nor a digest, the section is not shown at all.

### 9.9 Theme

Use only the page's variables; no colour literals in the new CSS or JS. Everything inside the window has
`border-radius: 0` (`#checklog-panel * { border-radius: 0; }`). Text inherits the page font.

| Use | Token |
|---|---|
| Window background, sticky headers | `--drawer` |
| Borders, rules, axis | `--line` |
| Text; secondary text and labels | `--ink`; `--muted` |
| Hover and chosen backgrounds | `--chip` |
| Input and digest backgrounds | `--glass` |
| Focus and chosen outlines, day-strip fill | `--accent` |
| Severity (set on `#checklog-panel`) | `--cl-major: var(--jev-red); --cl-small: var(--working); --cl-quiet: var(--muted);` |
| State classes | `--blocked` needs you, `--working` running, `--idle` paused, `--done` done, `--other` other (the colours agents have on the plane) |
| Resize grip | `--scroll-thumb` |

Reuse `.pf-seg`, `.fold-bar`, `.fold-caret` and `.fold-body`. Every new class starts with `cl-`. Adding
`#checklog-panel` to the two theme selector lists gives it the 8-Bit, Paper and Ink window frames. Focus is
shown with `outline: 1px solid var(--accent)` on `:focus-visible`.

The severity pair was measured with a colour-difference validator on all six themes: normal-vision difference
21 to 30, colour-deficient difference 14 to 22 (the floor is 15 and 8), contrast against the window at least
3.4 : 1.

### 9.10 Narrow screens (`max-width: 720px`)

`placePanel` returns `null`, and the shell clears its inline place and size. CSS: the chip sits at
`left: 10px; bottom: calc(25% + 20px)` (above Closed and Ships); expanded it spans `left: 10px; right: 10px`
with `max-height: 40%`; the grip is hidden and dragging is off; and
`#plane-wrap:has(#flow-panel:not([hidden])) #checklog-panel { display: none; }` while the flow sheet is open.

### 9.11 States

| State | What shows |
|---|---|
| No log, or the route is missing | Nothing; the element stays `hidden` |
| Log present, never opened | The chip |
| First expand, before the first answer | One line `loading…` |
| Refetching | The previous content at 60% opacity |
| Server unreachable | `offline` in the title bar; last content kept |
| No rows match | `No checks match.` |

Escape inside the window is handled there and stops there (clear the search box, or clear a pick), so it does
not also close the page's drawer or flow panel.

## 10. Tests

**`test_checks.py`** (new; `unittest`, temporary folders, no network, no file outside the repo). Keep one
`make_fixture(root, days=14, seed=7, now=None)` helper that writes a synthetic log: three kinds (`scan` hourly,
`codex` and `guard` every 10 minutes), states that cycle through all five classes, a few rows with major and
small findings, runs of identical quiet rows, one row of 40 lines, one row that mentions an 8-hex token, a
`CHANGELOG.md` with two entries and one digest. It is also what the manual run uses.

| Class | What it proves |
|---|---|
| `ParseTest` | Good rows are kept; a bad line, a non-object, a bad `ts`, a bad or reserved `kind` is skipped; `major: true`, `small: "3"`, `lines: "x"` and `state: 5` are coerced as section 4 says |
| `BoundsTest` | The tail read (with `FILE_BYTES_MAX` patched small) drops the partial first line; a line over `LINE_BYTES_MAX` is skipped; lines, characters, rows per month and kinds are capped; `[` nested 5,000 deep and an 8 MB line without a newline neither raise nor take more than 2 s |
| `LinksTest` | A symlinked or hard-linked month file is refused (skip when links cannot be made); a junction or symlink as the folder turns the feature off; a UNC folder turns it off without any `os.lstat`, `os.scandir` or `open` on it; a UNC path or device name inside a row is never opened or statted (as `PiParentPathTest` does) |
| `FilterSemanticsTest` | Against a reference copy of the tool's rules written in the test: kind, `ds`, `since` and `until` in all four forms (a bare date as `until` includes that day), `grep` case-insensitive over the joined lines, `major`, `limit`, and combinations give the same rows |
| `PagingTest` | Following `next` visits every row once, including many rows in one minute; a stale or malformed cursor is a 400; `PAGE_CHARS_MAX` ends a page early with `more` |
| `SummaryTest` | Kind counts ignore the chosen kind but respect `ds`, `major` and `grep`; `spark` has 24 slots that add up to `n`; `sev` is right; `last` is the newest row; `days` add up to `total`; more than 6 kinds give `other` |
| `SeriesTest` | The `auto` table of section 5.3; a too-fine request is coarsened; arrays have `count` entries and add up to the list's totals; buckets start on wall-clock multiples; a bucket's state is `blocked` if any, else its newest |
| `StateClassTest` | A table of phrases, including `still stopped at your request`, `it's still stopped`, `needs you.`, `running again; ...`, `{STATE}`, `""` |
| `DaysTest` | Totals equal a reference count; a second call opens no unchanged file; appending to one file re-reads only that file |
| `CacheTest` | At most `CACHE_MONTHS` parsed months are held; an unchanged file is not parsed again |
| `GrepTest` | `(a+)+b` against a row of forty `a`s returns `"slow"` within the (patched, 0.5 s) timeout plus a second; while it runs, another request to the same server answers within 0.5 s; `(` is a 400; a pattern over 200 characters is a 400; no header is a 403; a normal pattern gives the rows the reference gives |
| `NotesTest` | Entries are newest first and capped; `day` must be a real date; a missing digest is a 404; text is cut at the cap |
| `ReadOnlyTest` | After calling every route with many parameters, the folder's names, sizes and modification times are unchanged |
| `ApiTest` | Over HTTP, as `test_server.py` does (port 0, explicit `Host`): 200 and `nosniff` for a loopback host; 421 for another host; `{"enabled": false}` for a missing folder, an empty folder and a folder of invalid files; rows holding `<script>`, `</script>`, U+2028, a lone surrogate, NUL and a right-to-left override come back as JSON that parses, with no control or bidirectional character in any string |

**`checklog.test.js`** (new; `node --test`, same style as `filters.test.js`): preferences (junk in, defaults
out; bounds; `__proto__` and `constructor` keys ignored); `windowOf` and `queryString` (exact strings);
`minuteOf` and `tsOf` round-trip; the four formatters; `severity`; `foldRuns` (kinds interleaved, a major row
never folds and ends its kind's run, a day change ends a run, off means one entry per row, a kind named
`constructor` works); `groupDays`; `mergeRows` and `countNew`; `barLayout`; `heatStep`; `axisTicks` for 6 h,
24 h, 7 d and 100 d; `bandRuns` (merge, bridge one gap, not two); `pickCovers`; `agentTokens` (8 hex, a UUID,
nothing inside a 40-digit hash, at most 6); `splitByTokens` puts the text back together; `placePanel` (default
beside Waits; below the camera buttons when it would reach them; clamped into the plane; narrower beside an
open flow panel; content height until resized; `null` when narrow); every function survives `undefined`,
numbers and objects where it expects text.

Both existing suites must still pass unchanged.

## 11. Docs to update

- `README.md`: one row in the configuration table (`AGENT_DASH_CHECKS`); a short **Check log** section (what
  the window shows, the row format of section 4, a five-line example that appends a row, the state-class word
  table, the filter meanings); the security section (the page can now also read check text; a search starts one
  short-lived child Python process, isolated mode, killed after 2 s); the project layout table (`checks.py`,
  `checklog.js`, `checklog-panel.js`, `checklog.test.js`) and the API list.
- `AGENTS.md`: the map table; the Node test command (add `checklog.test.js`); in the privacy rule, add
  `/api/checks` to the routes that serve text by design.

## 12. Build order, cut lines, manual check

1. `paths.py`, `checks.py`, the `server.py` hook, `test_checks.py`. Run the Python suite.
2. `checklog.js`, `checklog.test.js`. Run the Node suite.
3. The shell: element, chip, status request, expand and collapse, placement, drag, resize, saved preferences,
   the CSS block, the `index.html` hooks.
4. Summary strip, filter row, list (folding, opening, paging, the "new" button).
5. Graphs: the timeline, its readout, picking.
6. The day strip.
7. Agent links (the two `plane.js` methods).
8. Notes.
9. README and AGENTS.md.

If the pass runs short, cut from the end of this list: Notes first, then agent links, then the day strip. Say
in your report what was cut. Steps 1 to 5 are not optional.

Manual check (your own server; never the one on 8765):

```sh
python -c "import pathlib, test_checks; test_checks.make_fixture(pathlib.Path(r'<tmp>/checks'))"
AGENT_DASH_PORT=8799 AGENT_DASH_STATE_DIR=<tmp>/state AGENT_DASH_CHECKS=<tmp>/checks python server.py
```

Open `http://127.0.0.1:8799/`. In an automated or hidden tab, call `PlaneView._settle(60)` before a screenshot
and `CheckLogPanel._refresh()` to force a fetch. Look at it at 1440 × 900 and 1100 × 800, in Space, Paper and
8-Bit at least. Then run it once with `AGENT_DASH_CHECKS` pointing at a folder that does not exist and confirm
that nothing shows and the console is clean.

## 13. Acceptance checklist

Scope and hygiene

- [ ] Changes only in this worktree and branch; nothing pushed; `main` untouched; the dashboard on 8765 was
      never stopped or restarted.
- [ ] New files are exactly `checks.py`, `checklog.js`, `checklog-panel.js`, `test_checks.py`,
      `checklog.test.js` (plus this plan). Edits to existing files stay within rule 7 of section 2.
- [ ] No text from a real check log, no user name and no absolute home path anywhere in the diff.
- [ ] No new third-party script, style, font or Python package; no network call.
- [ ] `innerHTML`, `outerHTML`, `insertAdjacentHTML` and `document.write` do not occur in the two new page
      files; data never becomes a class name, a selector or an object key.

Tests

- [ ] `python -m unittest discover -p "test_*.py"`: the 164 existing tests plus the new ones, no failures.
- [ ] `node --test filters.test.js jev.test.js runtimes.test.js checklog.test.js`: the 36 existing plus the new
      ones, no failures.

Server

- [ ] The feature is off (`{"enabled": false}`, no window) for a missing, empty, relative, UNC or linked folder.
- [ ] For the same arguments, the API and `checklog.py find --json` select the same rows on a real log (kind,
      `ds`, `since`, `until`, `grep`, `major`, `limit`). The reviewer runs this; it is not committed.
- [ ] A hostile fixture (huge line, deep JSON, control and bidirectional characters, markup, lone surrogates,
      50 kinds) answers in under 2 s and shows on the page as literal text.
- [ ] A catastrophic pattern answers within about 3 s with the timed-out message, and `/api/graph` keeps
      answering meanwhile. A search without the header is a 403.
- [ ] After using every route, the checks folder is byte-for-byte and time-for-time unchanged.

Window

- [ ] Collapsed by default: a chip of at most 260 × 32 px at (350, 10) on a 1440-wide viewport, clear of Waits
      and the camera buttons. It expands, collapses, drags, resizes and resets, and remembers all of that
      after a reload.
- [ ] Dragged over Waits, Closed, Ships, the camera buttons and an open flow panel, each of them stays on top.
      An opening flow panel makes the window step aside or narrow.
- [ ] Rotating, zooming and clicking the plane outside the window work as before.
- [ ] Every text inside the window has a computed font size of at least 12 px, and every element a computed
      border radius of 0, in all six themes. The new CSS has no colour literal.
- [ ] With few rows the window is only as tall as its content. No section shows a block of empty space.
- [ ] With **Graphs** closed, no series or days request is made. Opening it draws the timeline and the day
      strip; **Metric** and **Bucket** change them; the kind cells and the range scope them.
- [ ] Clicking a timeline column narrows the list to that span and shows the chip; clicking it again clears
      it. Clicking a day opens that day. Both work from the keyboard, and the readout says what is under the
      pointer or focus.
- [ ] State rows appear only for classes that occur, each labelled; a log without states shows no state row
      and no State cell.
- [ ] The list groups by day; **Fold repeats** folds identical quiet rows and never a row with a major
      finding; a run opens to its checks and a check opens to its verbatim lines; **Load older** adds rows
      without duplicates; a refresh never moves the scroll position or closes an opened row.
- [ ] Search matches what the command-line tool matches, shows `bad pattern` for an invalid one, and waits
      for a pause in typing.
- [ ] If built: a token that prefixes the session id of an agent on the plane is a button that selects and
      centres it; any other token is plain text. If built: Notes shows the changelog and a digest as plain
      text.
- [ ] At 720 px wide and below, the chip sits above Closed and Ships and hides while the flow sheet is open.
- [ ] With an older server (the API route answers 404), the page shows no window and logs no error.
