// Check-log browser rules (checklog.js). Run with: node --test
const test = require("node:test");
const assert = require("node:assert/strict");
const C = require("./checklog.js");

const row = (id, ts, kind, over = {}) => ({ id, ts, kind, tally: "0 major", major: 0, small: 0, lines: [`${kind} check ${ts.slice(11)}`], ...over });
const JUNK = [undefined, null, 0, 7, NaN, "", "x", {}, [], { a: 1 }, true];

test("preferences: junk in, defaults out", () => {
  for (const j of JUNK) assert.deepEqual(C.normalizePrefs(j), C.defaultPrefs());
  assert.deepEqual(C.parsePrefs("{nope"), C.defaultPrefs());
  assert.deepEqual(C.parsePrefs(undefined), C.defaultPrefs());
});

test("preferences: values kept, bounds and enums checked, prototype keys ignored", () => {
  const p = C.normalizePrefs({ open: true, range: "7d", kind: "codex", major: true, fold: false, graphs: true,
    metric: "majors", bucket: "1h", notes: true, geo: { x: 12.6, y: -1, w: 99999, h: Infinity }, extra: 1 });
  assert.deepEqual(p, { v: 1, open: true, geo: { x: 13, y: null, w: null, h: null }, range: "7d", kind: "codex",
    major: true, fold: false, graphs: true, metric: "majors", bucket: "1h", notes: true });
  assert.equal(C.normalizePrefs({ range: "2h", metric: "x", bucket: "2m", kind: "Bad Kind" }).range, "24h");
  assert.equal(C.normalizePrefs({ kind: "ds" }).kind, "ds");
  assert.equal(C.normalizePrefs({ kind: "x".repeat(30) }).kind, "");
  const evil = JSON.parse('{"__proto__": {"open": true}, "constructor": {"open": true}}');
  assert.equal(C.normalizePrefs(evil).open, false);
  assert.equal(C.parsePrefs('{"__proto__": {"range": "7d"}}').range, "24h");
  assert.deepEqual(C.parsePrefs(C.serializePrefs({ range: "3d", open: true })), { ...C.defaultPrefs(), range: "3d", open: true });
});

test("windowOf and queryString give exact strings", () => {
  const view = { range: "7d", pick: { since: "2026-01-15T09:20", until: "2026-01-15T09:30" }, day: null };
  assert.deepEqual(C.windowOf(view, true), { since: "2026-01-15T09:20", until: "2026-01-15T09:30" });
  assert.deepEqual(C.windowOf(view, false), { since: "7d", until: "" });
  assert.deepEqual(C.windowOf({ range: "7d", day: { from: "2026-01-12", to: "2026-01-15" } }, false),
    { since: "2026-01-12", until: "2026-01-15" });
  assert.deepEqual(C.windowOf(undefined, true), { since: "24h", until: "" });
  assert.equal(C.queryString({ limit: 200, grep: "a b|c", since: "24h", until: "", kind: "scan", major: true, before: "2026-01:5" }),
    "since=24h&kind=scan&major=1&grep=a%20b%7Cc&limit=200&before=2026-01%3A5");
  assert.equal(C.queryString({ major: false, limit: 0, x: 1 }), "limit=0");
  assert.equal(C.queryString(null), "");
});

test("minuteOf and tsOf round-trip", () => {
  for (const ts of ["1970-01-01T00:00", "2026-01-15T09:22", "2024-02-29T23:59", "2100-12-31T00:01"]) {
    assert.equal(C.tsOf(C.minuteOf(ts)), ts);
  }
  assert.equal(C.minuteOf("1970-01-01T01:01"), 61);
  for (const bad of ["2026-02-30T09:00", "2026-01-15T24:00", "2026-01-15 09:00", 5, null, {}]) assert.equal(C.minuteOf(bad), null);
  assert.equal(C.tsOf("x"), null);
  assert.equal(C.tsOf(NaN), null);
});

test("formatters", () => {
  assert.equal(C.fmtClock("2026-01-15T09:22"), "09:22");
  assert.equal(C.fmtDay("2026-01-15", "2026-01-20"), "Thu 15 Jan");
  assert.equal(C.fmtDay("2025-12-31", "2026-01-02"), "Wed 31 Dec 2025");
  assert.equal(C.fmtWhen("2026-01-15T09:22", "2026-01-15T10:00"), "09:22");
  assert.equal(C.fmtWhen("2026-01-14T09:22", "2026-01-15T10:00"), "14 Jan 09:22");
  assert.equal(C.fmtSpan("2026-01-15T09:20", "2026-01-15T09:30"), "09:20–09:30");
  assert.equal(C.fmtSpan("2026-01-14T22:00", "2026-01-15T04:00"), "14 Jan 22:00 – 15 Jan 04:00");
  assert.equal(C.fmtDays("2026-01-12", "2026-01-15", "2026-01-15"), "12 – 15 Jan");
  for (const j of JUNK) {
    assert.equal(typeof C.fmtClock(j), "string");
    assert.equal(typeof C.fmtDay(j, j), "string");
    assert.equal(typeof C.fmtWhen(j, j), "string");
    assert.equal(typeof C.fmtSpan(j, j), "string");
  }
});

test("severity", () => {
  assert.equal(C.severity(2, 0), "major");
  assert.equal(C.severity(0, 3), "small");
  assert.equal(C.severity(0, 0), "quiet");
  assert.equal(C.severity(undefined, "x"), "quiet");
});

test("foldRuns: interleaved kinds fold separately; majors stand alone and end a run; a day change ends a run", () => {
  const rows = [
    row("a", "2026-01-15T09:30", "guard"), row("b", "2026-01-15T09:30", "codex"),
    row("c", "2026-01-15T09:20", "guard"), row("d", "2026-01-15T09:20", "codex"),
    row("e", "2026-01-15T09:10", "guard", { major: 1 }), row("f", "2026-01-15T09:00", "guard"),
    row("g", "2026-01-15T08:50", "guard"), row("h", "2026-01-14T23:50", "guard"),
  ];
  const runs = C.foldRuns(rows, true).map(e => e.rows.map(r => r.id).join(""));
  assert.deepEqual(runs, ["ac", "bd", "e", "fg", "h"]);
  assert.equal(C.foldRuns(rows, false).length, rows.length);
  const differ = [row("a", "2026-01-15T09:30", "scan"), row("b", "2026-01-15T09:20", "scan", { tally: "1 small", small: 1 })];
  assert.equal(C.foldRuns(differ, true).length, 2);
  const ctor = [row("a", "2026-01-15T09:30", "constructor"), row("b", "2026-01-15T09:20", "constructor")];
  assert.equal(C.foldRuns(ctor, true).length, 1);
  assert.deepEqual(C.foldRuns("x", true), []);
  assert.deepEqual(C.foldRuns([null, 3], true), []);
});

test("groupDays keeps order", () => {
  const entries = C.foldRuns([row("a", "2026-01-15T09:30", "scan"), row("b", "2026-01-14T09:30", "codex"),
    row("c", "2026-01-14T08:30", "guard")], true);
  assert.deepEqual(C.groupDays(entries).map(g => [g.day, g.entries.length]), [["2026-01-15", 1], ["2026-01-14", 2]]);
  assert.deepEqual(C.groupDays(undefined), []);
});

test("mergeRows and countNew", () => {
  const fresh = [{ id: "n2" }, { id: "n1" }, { id: "a" }, { id: "b" }];
  const loaded = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
  assert.deepEqual(C.mergeRows(fresh, loaded).map(r => r.id), ["n2", "n1", "a", "b", "c", "d"]);
  assert.equal(C.countNew(fresh, "a"), 2);
  assert.equal(C.countNew(fresh, "zz"), 4);
  assert.equal(C.countNew(undefined, "a"), 0);
  assert.deepEqual(C.mergeRows(null, 5), []);
});

test("barLayout and heatStep", () => {
  assert.deepEqual(C.barLayout(145, 440), { slot: 440 / 145, gap: 1, bar: 2 });
  assert.deepEqual(C.barLayout(10, 400), { slot: 40, gap: 2, bar: 24 });
  assert.equal(C.barLayout(400, 300).bar, 1);
  assert.equal(C.barLayout(400, 300).gap, 0);
  assert.equal(C.barLayout("x", undefined).bar, 1);
  assert.equal(C.heatStep(0, 10), 0);
  assert.equal(C.heatStep(1, 10), 1);
  assert.equal(C.heatStep(5, 10), 3);
  assert.equal(C.heatStep(10, 10), 5);
  assert.equal(C.heatStep("x", null), 0);
});

test("axisTicks for 6 h, 24 h, 7 d and 100 d", () => {
  const start = C.minuteOf("2026-01-15T03:30");
  const six = C.axisTicks(start, 10, 37, 6);
  assert.ok(six.length <= 6 && six.length >= 3);
  assert.equal(six[0].label, "04:00");
  assert.equal(six[0].at, 3);
  const day = C.axisTicks(C.minuteOf("2026-01-14T09:30"), 10, 145, 6);
  assert.ok(day.length <= 6);
  assert.ok(day.some(t => t.label === "15 Jan"));
  const week = C.axisTicks(C.minuteOf("2026-01-08T09:00"), 60, 169, 6);
  assert.ok(week.length <= 6 && week.every(t => / \w{3}$/.test(t.label)));
  const hundred = C.axisTicks(C.minuteOf("2025-10-07T00:00"), 1440, 101, 6);
  assert.ok(hundred.length <= 6 && hundred.length >= 2);
  assert.deepEqual(C.axisTicks("x", 0, 0, 0), []);
});

test("bandRuns merges, bridges one gap, not two", () => {
  assert.deepEqual(C.bandRuns(["working", "working", null, "working", "done"]),
    [{ cls: "working", from: 0, to: 4 }, { cls: "done", from: 4, to: 5 }]);
  assert.deepEqual(C.bandRuns(["idle", null, null, "idle"]), [{ cls: "idle", from: 0, to: 1 }, { cls: "idle", from: 3, to: 4 }]);
  assert.deepEqual(C.bandRuns(["nope", "__proto__"]), []);
  assert.deepEqual(C.bandRuns(7), []);
});

test("pickCovers", () => {
  const pick = { since: "2026-01-15T09:20", until: "2026-01-15T09:40" };
  const m = C.minuteOf("2026-01-15T09:20");
  assert.equal(C.pickCovers(pick, m, 10), true);
  assert.equal(C.pickCovers(pick, m + 10, 10), true);
  assert.equal(C.pickCovers(pick, m + 20, 10), false);
  assert.equal(C.pickCovers(pick, m - 10, 10), false);
  assert.equal(C.pickCovers(null, m, 10), false);
});

test("agentTokens and splitByTokens", () => {
  const uuid = "0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b";
  const text = `agent 1a2b3c4d stuck; see ${uuid}; commit ${"ab".repeat(20)} and 1A2B3C4D again`;
  assert.deepEqual(C.agentTokens(text), ["1a2b3c4d", uuid]);
  const many = Array.from({ length: 9 }, (_, i) => `${i}`.repeat(8)).join(" ");
  assert.equal(C.agentTokens(many).length, 6);
  const parts = C.splitByTokens(text, C.agentTokens(text));
  assert.equal(parts.map(p => p.text).join(""), text);
  assert.deepEqual(parts.filter(p => p.token).map(p => p.token), ["1a2b3c4d", uuid, "1A2B3C4D"]);
  assert.deepEqual(C.splitByTokens("plain", []), [{ text: "plain", token: null }]);
  for (const j of JUNK) {
    assert.ok(Array.isArray(C.agentTokens(j)));
    assert.ok(Array.isArray(C.splitByTokens(j, j)));
  }
});

test("placePanel: the worked cases of the plan", () => {
  const none = { x: null, y: null, w: null, h: null };
  const cam = { left: 957, bottom: 46 };
  assert.deepEqual(C.placePanel(none, { W: 1416, H: 608, collapsed: true, chipW: 230, cam, flowW: 0 }),
    { x: 350, y: 10, w: 520, h: null, maxH: 377 });
  assert.deepEqual(C.placePanel(none, { W: 1416, H: 608, collapsed: false, cam, flowW: 0 }),
    { x: 350, y: 10, w: 520, h: null, maxH: 377 });
  const flow = C.placePanel(none, { W: 1416, H: 608, cam, flowW: 380 });
  assert.deepEqual([flow.x, flow.y, flow.w], [350, 10, 520]);
  const small = C.placePanel(none, { W: 1076, H: 520, cam: { left: 618, bottom: 46 }, flowW: 0 });
  assert.deepEqual([small.x, small.y, small.w, small.maxH], [350, 54, 520, 360]);
  const both = C.placePanel(none, { W: 1076, H: 520, cam: { left: 618, bottom: 46 }, flowW: 380 });
  assert.deepEqual([both.x, both.y, both.w], [326, 54, 360]);
});

test("placePanel: clamped into the plane, resized height kept in bounds, null when narrow", () => {
  const p = C.placePanel({ x: 5000, y: 5000, w: 300, h: 50 }, { W: 1000, H: 600, cam: null, flowW: 0 });
  assert.deepEqual(p, { x: 920, y: 560, w: 360, h: 160, maxH: 160 });
  const r = C.placePanel({ x: 20, y: 20, w: 600, h: 300 }, { W: 1000, H: 600 });
  assert.deepEqual([r.w, r.h, r.maxH], [600, 300, 546]);
  assert.equal(C.placePanel({}, { narrow: true }), null);
  for (const j of JUNK) assert.equal(typeof C.placePanel(j, j), "object");
});

test("cleaners keep only well-formed values", () => {
  const list = C.cleanList({ enabled: true, total: -3, majors: "x", rows: [{ id: "2026-01:5", ts: "2026-01-15T09:00", kind: "scan",
    lines: ["ok", 5, "z".repeat(5000)], major: Infinity, cls: "constructor" }, { id: "bad", ts: "x", kind: "scan" }],
  kinds: [{ kind: "__proto__", n: 3 }, { kind: "scan", n: 2, spark: [1, -1, "x"], sev: [2, 9] }], states: { byClass: { working: 2, evil: 9 } } });
  assert.equal(list.total, 0);
  assert.equal(list.rows.length, 1);
  assert.deepEqual(list.rows[0].lines.map(l => l.length), [2, 1200]);
  assert.equal(list.rows[0].major, 0);
  assert.equal(list.rows[0].cls, null);
  assert.deepEqual(list.kinds.map(k => k.kind), ["scan"]);
  assert.deepEqual(list.kinds[0].sev, [2, 0]);
  assert.equal(list.states.byClass.get("working"), 2);
  assert.equal(list.states.byClass.has("evil"), false);
  for (const j of JUNK) {
    assert.deepEqual(C.cleanList(j), { enabled: false });
    assert.deepEqual(C.cleanSeries(j), { enabled: false });
    assert.deepEqual(C.cleanDays(j), { enabled: false });
    assert.deepEqual(C.cleanNotes(j), { enabled: false });
  }
  const s = C.cleanSeries({ enabled: true, bucket: { minutes: 10, count: 3 }, kinds: ["scan"], n: [[1]], state: { cls: ["working", "x"] } });
  assert.deepEqual(s.n, [[1, 0, 0]]);
  assert.deepEqual(s.state.cls, ["working", null, null]);
});

test("listNeedsFetch: a pick, the window or a filter changing refetches; metric, bucket and fold do not", () => {
  const base = { range: "24h", day: null, pick: null, kind: "", major: false, grep: "", metric: "checks", bucket: "auto", fold: true };
  const pick = { since: "2026-01-15T09:00", until: "2026-01-15T09:10" };
  assert.equal(C.listNeedsFetch(base, { ...base, metric: "majors", bucket: "1h", fold: false }), false);
  assert.equal(C.listNeedsFetch({ ...base, pick }, base), true);          // a pick cleared by a bucket change
  assert.equal(C.listNeedsFetch(base, { ...base, pick }), true);
  assert.equal(C.listNeedsFetch(base, { ...base, range: "7d" }), true);
  assert.equal(C.listNeedsFetch(base, { ...base, kind: "scan" }), true);
  assert.equal(C.listNeedsFetch(base, { ...base, grep: "x" }), true);
  assert.equal(C.listNeedsFetch(base, { ...base }), false);              // the pressed preset again: nothing changed
  assert.equal(C.listNeedsFetch(null, undefined), false);
});

test("keepCells: an empty summary keeps the previous cells at zero", () => {
  const old = C.cleanList({ enabled: true, kinds: [{ kind: "scan", n: 4, majorRows: 1, spark: [1, 2], sev: [0, 2],
    last: { ts: "2026-01-15T09:00", major: 1, small: 0 } }], states: { n: 2, byClass: { working: 2 } } });
  const empty = C.cleanList({ enabled: true, kinds: [] });
  const kept = C.keepCells(empty, old);
  assert.deepEqual(kept.kinds.map(k => [k.kind, k.n, k.majorRows, k.last, k.spark, k.sev]), [["scan", 0, 0, null, [0, 0], [0, 0]]]);
  assert.equal(kept.states.n, 0);
  const full = C.cleanList({ enabled: true, kinds: [{ kind: "guard", n: 1 }] });
  assert.equal(C.keepCells(full, old), full);
  assert.equal(C.keepCells(empty, null), empty);
});

test("placePanel: an automatic height stops above Ships at 1024 x 768", () => {
  const none = { x: null, y: null, w: null, h: null };
  const ships = { left: 643, right: 1003, top: 340 };
  const p = C.placePanel(none, { W: 1004, H: 520, collapsed: false, cam: { left: 546, bottom: 46 }, flowW: 0, floors: [ships] });
  assert.equal(p.y, 54);
  assert.equal(p.maxH, 340 - 8 - 54);
  // No overlap sideways, not enough room, or a saved height: unchanged.
  const far = C.placePanel(none, { W: 1004, H: 520, collapsed: false, cam: null, flowW: 0, floors: [{ left: 0, right: 300, top: 340 }] });
  assert.equal(far.maxH, 360);
  const tight = C.placePanel(none, { W: 1004, H: 520, collapsed: false, cam: null, flowW: 0, floors: [{ left: 0, right: 2000, top: 100 }] });
  assert.equal(tight.maxH, 360);
  const saved = C.placePanel({ ...none, h: 400 }, { W: 1004, H: 520, collapsed: false, cam: null, flowW: 0, floors: [ships] });
  assert.equal(saved.maxH, 520 - 10 - 34);
});
