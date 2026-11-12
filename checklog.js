// Check-log browser: the pure rules behind the window over the check log (checklog-panel.js draws it; the server's
// checks.py does the filtering and bucketing). No DOM and no clock: time stamps are wall-clock text
// ("2026-01-15T09:22") and time maths goes through Date.UTC on the parsed numbers, so `node --test`
// (checklog.test.js) gives the same answers in every time zone. Every function accepts junk without throwing.
(function (root) {
  const RANGES = ["6h", "24h", "3d", "7d", "30d"];
  const METRICS = ["checks", "majors", "smalls"];
  const BUCKETS = ["auto", "10m", "30m", "1h", "6h", "1d"];
  const CLASSES = ["blocked", "working", "idle", "done", "other"];        // state classes, in display order
  const CLASS_WORDS = ["needs you", "running", "paused", "done", "other"];  // what each is called on the page
  const CLASS_SHORT = ["needs", "running", "paused", "done", "other"];      // timeline row labels
  const KIND = /^[a-z0-9][a-z0-9_-]{0,23}$/;
  const TS = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
  const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
  const ID = /^\d{4}-\d{2}:\d{1,12}$/;
  const GEO_MAX = 20000;
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  // Server bounds (checks.py), so a payload can never make the page hold more than the server would send.
  const MAX = { rows: 500, lines: 80, line: 1200, tally: 240, state: 400, stateText: 160, kinds: 7, days: 400,
    buckets: 400, slots: 24, changelog: 50, entry: 4000, digests: 120, digest: 262144 };

  const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
  const own = (o, k) => isObj(o) && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined;
  const pad = n => String(n).padStart(2, "0");

  function clip(text, n) {
    const s = typeof text === "string" ? text : text == null ? "" : String(text);
    const max = Math.max(1, Math.floor(Number(n)) || 1);
    return s.length > max ? s.slice(0, max - 1) + "…" : s;
  }

  // ---- preferences (saved per browser)
  function defaultPrefs() {
    return { v: 1, open: false, geo: { x: null, y: null, w: null, h: null }, range: "24h", kind: "", major: false,
      fold: true, graphs: false, metric: "checks", bucket: "auto", notes: false };
  }
  const kindOk = k => typeof k === "string" && (k === "ds" || KIND.test(k));
  function normalizePrefs(value) {
    const out = defaultPrefs();
    if (!isObj(value)) return out;
    const geo = own(value, "geo");
    for (const key of ["x", "y", "w", "h"]) {
      const n = own(geo, key);
      out.geo[key] = typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= GEO_MAX ? Math.round(n) : null;
    }
    for (const key of ["open", "major", "fold", "graphs", "notes"]) {
      if (typeof own(value, key) === "boolean") out[key] = own(value, key);
    }
    if (RANGES.includes(own(value, "range"))) out.range = own(value, "range");
    if (METRICS.includes(own(value, "metric"))) out.metric = own(value, "metric");
    if (BUCKETS.includes(own(value, "bucket"))) out.bucket = own(value, "bucket");
    const kind = own(value, "kind");
    if (kind === "" || kindOk(kind)) out.kind = kind;
    return out;
  }
  function parsePrefs(text) {
    try { return normalizePrefs(JSON.parse(String(text))); } catch (e) { return defaultPrefs(); }
  }
  function serializePrefs(prefs) { return JSON.stringify(normalizePrefs(prefs)); }

  // ---- requests
  // {since, until} for a request: a timeline pick (only withPick), else a day span from the day strip, else a range.
  function windowOf(view, withPick) {
    const v = isObj(view) ? view : {};
    const pick = own(v, "pick"), day = own(v, "day");
    if (withPick && isObj(pick) && TS.test(own(pick, "since")) && TS.test(own(pick, "until"))) {
      return { since: pick.since, until: pick.until };
    }
    if (isObj(day) && DAY.test(own(day, "from")) && DAY.test(own(day, "to"))) return { since: day.from, until: day.to };
    return { since: RANGES.includes(own(v, "range")) ? v.range : "24h", until: "" };
  }
  // Whether the list must be fetched again after a view change: its window (pick included) or a filter changed.
  function listNeedsFetch(before, after) {
    const a = isObj(before) ? before : {}, b = isObj(after) ? after : {};
    if (JSON.stringify(windowOf(a, true)) !== JSON.stringify(windowOf(b, true))) return true;
    return ["kind", "major", "grep"].some(k => a[k] !== b[k]);
  }
  // A summary with no kinds (nothing matched) keeps the previous cells at zero, so the strip does not jump.
  function keepCells(fresh, old) {
    if (!isObj(fresh) || !Array.isArray(fresh.kinds) || fresh.kinds.length || !isObj(old) || !Array.isArray(old.kinds)) return fresh;
    const kinds = old.kinds.map(k => ({ ...k, n: 0, majors: 0, smalls: 0, majorRows: 0, last: null,
      spark: k.spark.map(() => 0), sev: k.sev.map(() => 0) }));
    const states = fresh.states || (old.states ? { n: 0, byClass: new Map(), last: null } : null);
    return { ...fresh, kinds, states };
  }
  const QUERY_ORDER =["since", "until", "kind", "major", "grep", "bucket", "limit", "before", "day"];
  function queryString(params) {
    const parts = [];
    for (const key of QUERY_ORDER) {
      const v = own(params, key);
      if (v === undefined || v === null || v === "" || v === false) continue;
      parts.push(key + "=" + encodeURIComponent(v === true ? "1" : String(v)));
    }
    return parts.join("&");
  }

  // ---- time
  function minuteOf(ts) {
    const m = TS.exec(typeof ts === "string" ? ts : "");
    if (!m) return null;
    const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
    const back = new Date(ms);
    if (back.getUTCMonth() !== +m[2] - 1 || back.getUTCDate() !== +m[3] || +m[4] > 23 || +m[5] > 59) return null;
    return ms / 60000;
  }
  function tsOf(minute) {
    if (typeof minute !== "number" || !Number.isFinite(minute)) return null;
    const d = new Date(Math.floor(minute) * 60000);
    if (Number.isNaN(d.getTime())) return null;
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  }
  const dayOf = ts => (typeof ts === "string" && DAY.test(ts.slice(0, 10)) ? ts.slice(0, 10) : "");
  function dayParts(day) {
    const m = DAY.exec(typeof day === "string" ? day : "");
    if (!m) return null;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    if (d.getUTCDate() !== +m[3]) return null;
    return { y: +m[1], mo: +m[2] - 1, d: +m[3], wd: d.getUTCDay() };
  }
  function addDays(day, n) {
    const p = dayParts(day);
    if (!p) return "";
    const d = new Date(Date.UTC(p.y, p.mo, p.d + (Math.floor(Number(n)) || 0)));
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
  }
  function fmtClock(ts) { return typeof ts === "string" && TS.test(ts) ? ts.slice(11, 16) : ""; }
  function fmtDay(day, today) {
    const p = dayParts(day);
    if (!p) return "";
    const t = dayParts(today);
    return `${WEEKDAYS[p.wd]} ${p.d} ${MONTHS[p.mo]}` + (t && t.y !== p.y ? ` ${p.y}` : "");
  }
  const shortDay = day => { const p = dayParts(day); return p ? `${p.d} ${MONTHS[p.mo]}` : ""; };
  function fmtWhen(ts, now) {
    if (!(typeof ts === "string" && TS.test(ts))) return "";
    return dayOf(ts) === dayOf(now) ? fmtClock(ts) : `${shortDay(dayOf(ts))} ${fmtClock(ts)}`;
  }
  function fmtSpan(since, until) {
    if (!(typeof since === "string" && TS.test(since) && typeof until === "string" && TS.test(until))) return "";
    if (dayOf(since) === dayOf(until)) return `${fmtClock(since)}–${fmtClock(until)}`;
    return `${shortDay(dayOf(since))} ${fmtClock(since)} – ${shortDay(dayOf(until))} ${fmtClock(until)}`;
  }
  // "Thu 15 Jan" or "12 – 15 Jan" for a day span from the day strip.
  function fmtDays(from, to, today) {
    if (from === to) return fmtDay(from, today);
    const a = dayParts(from), b = dayParts(to);
    if (!a || !b) return "";
    return a.mo === b.mo && a.y === b.y ? `${a.d} – ${b.d} ${MONTHS[b.mo]}` : `${shortDay(from)} – ${shortDay(to)}`;
  }

  function severity(majors, smalls) {
    return Number(majors) > 0 ? "major" : Number(smalls) > 0 ? "small" : "quiet";
  }
  function classIndex(cls) { return CLASSES.indexOf(cls); }
  function classWord(cls) { const i = CLASSES.indexOf(cls); return i < 0 ? "other" : CLASS_WORDS[i]; }

  // ---- list
  function foldKey(row) {
    const r = isObj(row) ? row : {};
    const lines = Array.isArray(r.lines) ? r.lines.map(x => String(x)) : [];
    return [String(r.kind), Number(r.major) || 0, Number(r.small) || 0, String(r.tally),
      (lines[0] || "").replace(/\d+/g, "#"), lines.slice(1).join("\n")].join("\u0001");
  }
  // Rows arrive newest first. A quiet row joins the open run of its kind when its key and day match.
  function foldRuns(rows, enabled) {
    const out = [], open = new Map();              // kind -> the run a later row of that kind may join
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!isObj(row)) continue;
      const key = foldKey(row), day = String(row.ts).slice(0, 10), run = open.get(row.kind);
      if (enabled && run && !row.major && run.key === key && run.day === day) { run.rows.push(row); continue; }
      const entry = { key, day, rows: [row] };
      out.push(entry);
      if (row.major) open.delete(row.kind); else open.set(row.kind, entry);   // a major row always stands alone
    }
    return out;                                    // an entry with one row is a plain row
  }
  function groupDays(entries) {
    const out = [];
    for (const e of Array.isArray(entries) ? entries : []) {
      if (!isObj(e)) continue;
      const day = String(e.day);
      const last = out[out.length - 1];
      if (last && last.day === day) last.entries.push(e); else out.push({ day, entries: [e] });
    }
    return out;
  }
  function mergeRows(fresh, loaded) {
    const out = [], seen = new Set();
    for (const r of [...(Array.isArray(fresh) ? fresh : []), ...(Array.isArray(loaded) ? loaded : [])]) {
      if (!isObj(r) || seen.has(r.id)) continue;
      seen.add(r.id);
      out.push(r);
    }
    return out;
  }
  function countNew(fresh, shownNewestId) {
    const list = Array.isArray(fresh) ? fresh : [];
    const i = list.findIndex(r => isObj(r) && r.id === shownNewestId);
    return i < 0 ? list.length : i;
  }

  // ---- charts
  function barLayout(count, width) {
    const n = Math.max(1, Math.floor(Number(count)) || 1), w = Math.max(0, Number(width) || 0);
    const slot = w / n;
    const gap = slot >= 6 ? 2 : slot >= 3 ? 1 : 0;
    return { slot, gap, bar: Math.min(24, Math.max(1, Math.floor(slot - gap))) };
  }
  function heatStep(value, max) {
    const v = Number(value) || 0, m = Number(max) || 0;
    if (v <= 0 || m <= 0) return 0;
    return 1 + Math.min(4, Math.floor(4 * v / m));
  }
  const TICK_STEPS = [30, 60, 120, 180, 360, 720, 1440, 2880, 10080, 20160, 43200];
  function axisTicks(startMinute, sizeMinutes, count, maxLabels) {
    const start = Number(startMinute), size = Number(sizeMinutes), n = Math.floor(Number(count)), cap = Math.floor(Number(maxLabels));
    if (!Number.isFinite(start) || !(size > 0) || !(n > 0) || !(cap > 0)) return [];
    const end = start + size * n;
    for (const step of TICK_STEPS) {
      const first = Math.ceil(start / step) * step;
      if (first > end || Math.floor((end - first) / step) + 1 > cap) continue;
      const out = [];
      for (let t = first; t <= end; t += step) {
        const ts = tsOf(t);
        const label = step >= 1440 || t % 1440 === 0 ? shortDay(dayOf(ts)) : fmtClock(ts);
        out.push({ at: (t - start) / size, label });
      }
      return out;
    }
    return [];
  }
  // [{cls, from, to}] (to exclusive): equal neighbours merged; one empty bucket between two of a class is bridged.
  function bandRuns(classes) {
    const list = Array.isArray(classes) ? classes : [];
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const cls = CLASSES.includes(list[i]) ? list[i] : null;
      const last = out[out.length - 1];
      if (!cls) {
        if (last && last.to === i && i + 1 < list.length && list[i + 1] === last.cls) last.to = i + 1;
        continue;
      }
      if (last && last.cls === cls && last.to === i) last.to = i + 1;
      else out.push({ cls, from: i, to: i + 1 });
    }
    return out;
  }
  function pickCovers(pick, bucketStartMinute, sizeMinutes) {
    if (!isObj(pick)) return false;
    const a = minuteOf(pick.since), b = minuteOf(pick.until), s = Number(bucketStartMinute), z = Number(sizeMinutes);
    if (a === null || b === null || !Number.isFinite(s) || !(z > 0)) return false;
    return s >= a && s + z <= b;
  }

  // ---- agent links: 8 hex digits or a full UUID, on word boundaries (nothing inside a longer hash)
  const TOKEN = /\b(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{8})\b/gi;
  function agentTokens(text) {
    const out = [], seen = new Set();
    if (typeof text !== "string") return out;
    for (const m of text.matchAll(TOKEN)) {
      const t = m[0].toLowerCase();
      if (seen.has(t)) continue;
      seen.add(t);
      out.push(m[0]);
      if (out.length >= 6) break;
    }
    return out;
  }
  function splitByTokens(text, tokens) {
    const s = typeof text === "string" ? text : "";
    const want = new Set((Array.isArray(tokens) ? tokens : []).filter(t => typeof t === "string").map(t => t.toLowerCase()));
    const out = [];
    let at = 0;
    if (want.size) {
      for (const m of s.matchAll(TOKEN)) {
        if (!want.has(m[0].toLowerCase())) continue;
        if (m.index > at) out.push({ text: s.slice(at, m.index), token: null });
        out.push({ text: m[0], token: m[0] });
        at = m.index + m[0].length;
      }
    }
    if (at < s.length || !out.length) out.push({ text: s.slice(at), token: null });
    return out;
  }

  // ---- placement on the plane (plan section 9.1)
  const EDGE = 10, BOTTOM = 34, ANCHOR_X = 350, DEF_W = 520, MIN_W = 360, MIN_H = 160;
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);
  const numOr = (v, d) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  function placePanel(geo, box) {
    const g = isObj(geo) ? geo : {}, b = isObj(box) ? box : {};
    if (b.narrow) return null;
    const W = numOr(b.W, 0), H = numOr(b.H, 0), flowW = numOr(b.flowW, 0), chipW = numOr(b.chipW, 230);
    const collapsed = !!b.collapsed;
    const gx = numOr(g.x, null), gy = numOr(g.y, null), gw = numOr(g.w, null), gh = numOr(g.h, null);
    const right = W - EDGE - flowW;
    let w = clamp(gw === null ? DEF_W : gw, MIN_W, Math.max(MIN_W, W - 2 * EDGE));
    const need = collapsed ? chipW : MIN_W;
    const auto = gx === null;
    let x, y;
    if (auto) {
      x = ANCHOR_X + need <= right ? ANCHOR_X : Math.max(EDGE, right - need);
      y = EDGE;
    } else {
      x = clamp(gx, 0, Math.max(0, W - 80));
      y = clamp(gy === null ? EDGE : gy, 0, Math.max(0, H - 40));
    }
    if (!collapsed && x + w > right) w = Math.max(MIN_W, right - x);
    const size = collapsed ? chipW : w;
    const cam = isObj(b.cam) ? b.cam : null;
    if (auto && cam && x + size > numOr(cam.left, Infinity) - 8) y = numOr(cam.bottom, 0) + 8;
    const availH = Math.max(MIN_H, H - y - BOTTOM);
    const h = gh === null ? null : clamp(gh, MIN_H, availH);
    let maxH = gh === null ? Math.min(availH, Math.max(360, Math.round(0.62 * H))) : availH;
    // An automatic height stops above a bottom window (Closed, Ships) it would overlap, when there is room.
    if (gh === null) {
      for (const f of Array.isArray(b.floors) ? b.floors : []) {
        if (!isObj(f) || !(numOr(f.left, Infinity) < x + size && numOr(f.right, -Infinity) > x)) continue;
        const room = numOr(f.top, Infinity) - 8 - y;
        if (room >= MIN_H && room < maxH) maxH = room;
      }
    }
    return { x, y, w, h, maxH };
  }

  // ---- payload cleaners: numbers finite and not negative, strings cut, arrays cut to the server's bounds
  const num = v => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
  const str = (v, max) => (typeof v === "string" ? clip(v, max) : "");
  const arr = (v, max) => (Array.isArray(v) ? v.slice(0, max) : []);
  const tsOr = v => (typeof v === "string" && TS.test(v) ? v : null);
  const kindStr = v => (typeof v === "string" && (KIND.test(v)) ? v : null);
  const cls = v => (CLASSES.includes(v) ? v : null);
  function cleanRow(r) {
    if (!isObj(r) || typeof r.id !== "string" || !ID.test(r.id) || !tsOr(r.ts) || !kindStr(r.kind)) return null;
    return { id: r.id, ts: r.ts, kind: r.kind, tally: str(r.tally, MAX.tally), major: num(r.major), small: num(r.small),
      state: typeof r.state === "string" ? clip(r.state, MAX.state) : null, cls: cls(r.cls),
      lines: arr(r.lines, MAX.lines).filter(x => typeof x === "string").map(x => clip(x, MAX.line)), cut: num(r.cut) };
  }
  function cleanWindow(w) {
    return { since: tsOr(own(w, "since")), until: tsOr(own(w, "until")), clamped: own(w, "clamped") === true };
  }
  function cleanList(p) {
    if (!isObj(p) || p.enabled !== true) return { enabled: false };
    const kinds = arr(p.kinds, MAX.kinds).map(k => isObj(k) && kindStr(k.kind) ? {
      kind: k.kind, n: num(k.n), majors: num(k.majors), smalls: num(k.smalls), majorRows: num(k.majorRows),
      last: isObj(k.last) && tsOr(k.last.ts) ? { ts: k.last.ts, major: num(k.last.major), small: num(k.last.small) } : null,
      spark: arr(k.spark, MAX.slots).map(num), sev: arr(k.sev, MAX.slots).map(v => (v === 1 || v === 2 ? v : 0)),
    } : null).filter(Boolean);
    const st = isObj(p.states) ? p.states : null;
    const byClass = new Map();
    if (st && isObj(st.byClass)) for (const c of CLASSES) byClass.set(c, num(own(st.byClass, c)));
    return {
      enabled: true, now: tsOr(p.now), window: cleanWindow(p.window),
      total: num(p.total), majors: num(p.majors), smalls: num(p.smalls), majorRows: num(p.majorRows),
      days: arr(p.days, MAX.days).filter(d => isObj(d) && dayParts(d.day))
        .map(d => ({ day: d.day, n: num(d.n), majors: num(d.majors), smalls: num(d.smalls) })),
      kinds,
      states: st ? { n: num(st.n), byClass,
        last: isObj(st.last) ? { ts: tsOr(st.last.ts), cls: cls(st.last.cls) || "other", text: str(st.last.text, MAX.stateText) } : null } : null,
      rows: arr(p.rows, MAX.rows).map(cleanRow).filter(Boolean),
      more: p.more === true, next: typeof p.next === "string" && ID.test(p.next) ? p.next : null,
      grep: p.grep === "ok" || p.grep === "slow" ? p.grep : null,
    };
  }
  function cleanSeries(p) {
    if (!isObj(p) || p.enabled !== true || !isObj(p.bucket)) return { enabled: false };
    const count = Math.min(MAX.buckets, Math.floor(num(p.bucket.count)));
    const dense = a => { const out = arr(a, count).map(num); while (out.length < count) out.push(0); return out; };
    const kinds = arr(p.kinds, MAX.kinds).map(k => kindStr(k) || "other");
    const lanes = name => kinds.map((_, i) => dense(Array.isArray(p[name]) ? p[name][i] : null));
    const st = isObj(p.state) ? p.state : null;
    return {
      enabled: true, now: tsOr(p.now), window: cleanWindow(p.window),
      bucket: { minutes: [10, 30, 60, 360, 1440].includes(p.bucket.minutes) ? p.bucket.minutes : 60,
        requested: BUCKETS.includes(p.bucket.requested) ? p.bucket.requested : "auto",
        coarsened: p.bucket.coarsened === true, start: tsOr(p.bucket.start), count },
      kinds, n: lanes("n"), majors: lanes("majors"), smalls: lanes("smalls"),
      state: st ? { cls: Array.from({ length: count }, (_, i) => cls(arr(st.cls, count)[i])),
        n: dense(st.n), text: Array.from({ length: count }, (_, i) => str(arr(st.text, count)[i], MAX.stateText) || null) } : null,
      grep: p.grep === "ok" || p.grep === "slow" ? p.grep : null,
    };
  }
  function cleanDays(p) {
    if (!isObj(p) || p.enabled !== true) return { enabled: false };
    const kinds = arr(p.kinds, MAX.kinds).map(k => kindStr(k) || "other");
    const fit = a => { const out = arr(a, kinds.length).map(num); while (out.length < kinds.length) out.push(0); return out; };
    return { enabled: true, now: tsOr(p.now), first: dayParts(p.first) ? p.first : null, last: dayParts(p.last) ? p.last : null,
      kinds, days: arr(p.days, MAX.days).filter(d => isObj(d) && dayParts(d.day))
        .map(d => ({ day: d.day, n: fit(d.n), majors: fit(d.majors), smalls: fit(d.smalls) })) };
  }
  function cleanNotes(p) {
    if (!isObj(p) || p.enabled !== true) return { enabled: false };
    if (typeof p.day === "string") {
      return { enabled: true, day: dayParts(p.day) ? p.day : null, text: str(p.text, MAX.digest), cut: p.cut === true };
    }
    return { enabled: true,
      changelog: arr(p.changelog, MAX.changelog).filter(isObj).map(e => ({ at: str(e.at, 16), text: str(e.text, MAX.entry) })),
      digests: arr(p.digests, MAX.digests).filter(d => dayParts(d)) };
  }

  const api = { RANGES, METRICS, BUCKETS, CLASSES, CLASS_WORDS, CLASS_SHORT, clip, defaultPrefs, normalizePrefs,
    parsePrefs, serializePrefs, windowOf, listNeedsFetch, keepCells, queryString, minuteOf, tsOf, dayOf, addDays, fmtClock, fmtDay, fmtWhen,
    fmtSpan, fmtDays, severity, classIndex, classWord, foldKey, foldRuns, groupDays, mergeRows, countNew, barLayout,
    heatStep, axisTicks, bandRuns, pickCovers, agentTokens, splitByTokens, placePanel, cleanList, cleanSeries,
    cleanDays, cleanNotes };
  if (root) root.CheckLog = api;
  if (typeof module === "object" && module && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : null);
