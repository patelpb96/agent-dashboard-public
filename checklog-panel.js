// Check-log browser window: floats on the plane, a small chip until opened. Reads /api/checks (checks.py) only.
// Three layers: the shell (element, chip, placement, drag, resize, preferences, fetching, refresh timer), the
// sections (summary, filters, graphs, list, notes; each {id, build, update}) and the charts inside Graphs
// (timeline, dayStrip; each {id, needs, draw}). The rules live in checklog.js (window.CheckLog).
// Every string from the server goes on the page as text: no innerHTML anywhere, and data never becomes a class
// name, a selector or an object key (kinds live in arrays and Maps).
(function () {
  const C = window.CheckLog;
  if (!C) return;
  const SVG = "http://www.w3.org/2000/svg";
  const PREFS_KEY = "agent-dashboard-checklog";
  const REFRESH_MS = 60000, PROBE_MS = 300000, DAYS_MS = 300000, TYPE_MS = 350;
  const HEADER = { "X-Agent-Dash": "checks" };
  const KIND_RE = /^[a-z0-9][a-z0-9_-]{0,23}$/;
  const HEX = /^#[0-9a-f]{6}$/i;
  // CSS classes the code picks from fixed tables (never from data).
  const SEV_CLASS = { quiet: "cl-sev-0", small: "cl-sev-1", major: "cl-sev-2" };
  const SEV_BY_NUM = ["cl-sev-0", "cl-sev-1", "cl-sev-2"];
  const STATE_CLASS = new Map(C.CLASSES.map(c => [c, "cl-st-" + c]));
  const METRIC_KEY = new Map([["checks", "n"], ["majors", "majors"], ["smalls", "smalls"]]);
  const METRIC_WORD = new Map([["checks", "Checks"], ["majors", "Majors"], ["smalls", "Smalls"]]);
  const BUCKET_WORD = new Map([["auto", "Auto"], ["10m", "10m"], ["30m", "30m"], ["1h", "1h"], ["6h", "6h"], ["1d", "1d"]]);
  const BUCKET_TEXT = new Map([[10, "10 min"], [30, "30 min"], [60, "hour"], [360, "6 hours"], [1440, "day"]]);

  let wrap = null, panel = null, bar = null, body = null, fixed = null, scroll = null, grip = null;
  let prefs = C.defaultPrefs();
  let enabled = false, started = false, offline = false;
  const view = { range: "24h", day: null, pick: null, kind: "", major: false, grep: "", fold: true, metric: "checks", bucket: "auto" };
  const data = { status: null, summary: null, list: null, series: null, days: null, notes: null, digest: null };
  const pending = new Map();      // request type -> {ctrl, seq}
  let seq = 0, lastRefresh = 0, daysAt = 0, probeTimer = null, refreshTimer = null;
  let listBusy = false, listError = "", listRows = [], listMore = false, listNext = null, freshWaiting = null;
  const openRows = new Set(), openRuns = new Set();
  let notesLoaded = false, digestDay = null;
  let pickAnchor = null, dayAnchor = null, redrawTimer = null;
  let badGrep = null, scrollToList = false, watching = false;

  // ---- small DOM helpers (text only)
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function button(cls, text, onClick, title) {
    const b = el("button", cls, text);
    b.type = "button";
    if (title) b.title = title;
    if (onClick) b.addEventListener("click", onClick);
    return b;
  }
  function svg(tag, attrs, cls) {
    const e = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, String(v));
    if (cls) e.setAttribute("class", cls);
    return e;
  }
  function square(cls, title) {
    const s = el("span", "cl-sq " + cls);
    if (title) s.title = title;
    return s;
  }
  const plane = () => window.PlaneView || null;
  const filters = () => window.PlaneFilters || null;
  function stripe(node, kind) {
    try {
      const info = filters() && filters().servedRuntime ? filters().servedRuntime(kind) : null;
      if (info && typeof info.color === "string" && HEX.test(info.color)) node.style.setProperty("--cl-stripe", info.color);
    } catch (e) { /* optional */ }
  }
  const today = () => C.dayOf((data.status && data.status.now) || (data.summary && data.summary.now) || "");
  const nowTs = () => (data.summary && data.summary.now) || (data.status && data.status.now) || "";

  // ---- preferences
  function loadPrefs() {
    try { prefs = C.parsePrefs(localStorage.getItem(PREFS_KEY)); } catch (e) { prefs = C.defaultPrefs(); }
    Object.assign(view, { range: prefs.range, kind: prefs.kind, major: prefs.major, fold: prefs.fold,
      metric: prefs.metric, bucket: prefs.bucket });
  }
  function savePrefs() {
    Object.assign(prefs, { range: view.range, kind: view.kind, major: view.major, fold: view.fold, metric: view.metric,
      bucket: view.bucket });
    try { localStorage.setItem(PREFS_KEY, C.serializePrefs(prefs)); } catch (e) { /* storage blocked */ }
  }

  // ---- fetching
  async function request(type, url) {
    const old = pending.get(type);
    if (old) old.ctrl.abort();
    const mine = { ctrl: new AbortController(), seq: ++seq };
    pending.set(type, mine);
    try {
      const res = await fetch(url, { cache: "no-store", headers: HEADER, signal: mine.ctrl.signal });
      let body = null;
      try { body = await res.json(); } catch (e) { body = null; }
      if (pending.get(type) !== mine) return { stale: true };
      return { status: res.status, body };
    } catch (e) {
      if (pending.get(type) !== mine || (e && e.name === "AbortError")) return { stale: true };
      return { status: 0, body: null };
    } finally {
      if (pending.get(type) === mine) pending.delete(type);
    }
  }
  const filterParams = () => ({ kind: view.kind, major: view.major, grep: view.grep });

  async function fetchStatus() {
    const r = await request("status", "/api/checks?" + C.queryString({ since: "24h", limit: 0 }));
    if (r.stale) return null;
    if (r.status !== 200) { offline = enabled; return false; }
    const clean = C.cleanList(r.body);
    offline = false;
    if (!clean.enabled) { if (enabled) disable(); return false; }
    data.status = clean;
    return true;
  }
  async function fetchList(older) {
    const key = listKey();
    if (!older) {
      // A new first page makes a pending "Load older" meaningless.
      const o = pending.get("older");
      if (o) { o.ctrl.abort(); pending.delete("older"); }
    }
    const win = C.windowOf(view, true);
    const params = { ...win, ...filterParams(), limit: 200, before: older ? listNext : "" };
    listBusy = true;
    update("list");
    const tasks = [request(older ? "older" : "list", "/api/checks?" + C.queryString(params))];
    const wantSummary = !older && view.pick;
    if (wantSummary) tasks.push(request("summary", "/api/checks?" + C.queryString({ ...C.windowOf(view, false), ...filterParams(), limit: 0 })));
    const [r, s] = await Promise.all(tasks);
    if (r.stale || (older && key !== listKey())) return;
    listBusy = false;
    if (r.status === 400 && r.body && r.body.error === "stale cursor" && older) { listRows = []; return fetchList(false); }
    if (r.status === 400 && r.body && typeof r.body.error === "string") {
      listError = r.body.error === "bad pattern" ? "bad pattern" : "bad request";
      badGrep = r.body.error === "bad pattern" ? view.grep : null;
      update("list"); update("view");
      return;
    }
    if (r.status !== 200) { offline = true; update("status"); update("list"); return; }
    offline = false;
    listError = "";
    badGrep = null;
    const clean = C.cleanList(r.body);
    if (!clean.enabled) return;
    if (older) {
      listRows = C.mergeRows(listRows, clean.rows);
      listMore = clean.more; listNext = clean.next;
    } else {
      applyFresh(clean);
      if (!view.pick) data.summary = C.keepCells(clean, data.summary);
      else if (s && !s.stale && s.status === 200) { const cs = C.cleanList(s.body); if (cs.enabled) data.summary = C.keepCells(cs, data.summary); }
    }
    update("list"); update("view");
    if (!older && scrollToList && scroll) {
      // A pick made in the graphs: bring the list into sight when it is below the fold.
      scrollToList = false;
      const top = listTop();
      if (top > scroll.scrollTop + scroll.clientHeight - 60) scroll.scrollTop = top;
    }
  }
  // Where the list starts inside the scrolling area (graphs and notes sit above it).
  function listTop() {
    if (!scroll || !listSection.el) return 0;
    return Math.max(0, Math.round(listSection.el.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop));
  }
  // A refreshed first page: in place when the list is at the top, otherwise held behind the "new" button.
  function applyFresh(clean, force) {
    const atTop = !scroll || scroll.scrollTop <= listTop() + 4;
    const sameView = data.list && data.list.key === listKey();
    clean.key = listKey();
    if (sameView && !force && !atTop && listRows.length && C.countNew(clean.rows, listRows[0].id) > 0) {
      freshWaiting = clean;
      data.list = { ...clean, rows: data.list.rows };
      return;
    }
    const keepOlder = sameView && listRows.length > clean.rows.length;
    listRows = sameView ? C.mergeRows(clean.rows, keepOlder ? listRows : []) : clean.rows;
    if (!keepOlder) { listMore = clean.more; listNext = clean.next; }
    freshWaiting = null;
    data.list = clean;
  }
  const listKey = () => JSON.stringify([C.windowOf(view, true), view.kind, view.major, view.grep]);
  async function fetchSeries() {
    const params = { ...C.windowOf(view, false), ...filterParams(), bucket: view.bucket };
    const r = await request("series", "/api/checks/series?" + C.queryString(params));
    if (r.stale) return;
    if (r.status === 200) { const s = C.cleanSeries(r.body); if (s.enabled) data.series = s; }
    update("series");
  }
  async function fetchDays(force) {
    if (!force && data.days && Date.now() - daysAt < DAYS_MS) return;
    const r = await request("days", "/api/checks/days");
    if (r.stale) return;
    if (r.status === 200) { const d = C.cleanDays(r.body); if (d.enabled) { data.days = d; daysAt = Date.now(); } }
    update("days");
  }
  async function fetchNotes(day) {
    const r = await request(day ? "digest" : "notes", "/api/checks/notes" + (day ? "?" + C.queryString({ day }) : ""));
    if (r.stale) return;
    const n = r.status === 200 ? C.cleanNotes(r.body) : { enabled: false };
    if (day) data.digest = n.enabled ? n : { enabled: true, day, text: "digest unavailable", cut: false };
    else { data.notes = n.enabled ? n : null; notesLoaded = true; }
    update("notes");
  }

  async function refresh(force) {
    if (!panel || !enabled || (!force && document.hidden)) return;
    lastRefresh = Date.now();
    const ok = await fetchStatus();
    if (ok === false && !enabled) return;
    update("status");
    if (!prefs.open) return;
    const refused = !!view.grep && view.grep === badGrep;
    const jobs = refused ? [] : [fetchList(false)];
    if (prefs.graphs) { if (!refused) jobs.push(fetchSeries()); jobs.push(fetchDays(false)); }
    if (force && notesLoaded) jobs.push(fetchNotes());
    await Promise.all(jobs);
  }

  // ---- shell
  function build() {
    panel = el("section", "cl-panel");
    panel.id = "checklog-panel";
    panel.hidden = true;
    panel.setAttribute("aria-label", "Check log");
    bar = el("div", "cl-bar");
    const toggle = button("cl-toggle", null, () => { if (!dragMoved) setOpen(!prefs.open); });
    toggle.append(el("span", "fold-caret", "▸"), el("span", "cl-title", "Checks"));
    const squares = el("span", "cl-squares");
    const status = el("span", "cl-status");
    const refreshBtn = button("cl-refresh", "↻", () => refresh(true), "Refresh now");
    refreshBtn.setAttribute("aria-label", "Refresh the check log");
    bar.append(toggle, squares, status, refreshBtn);
    body = el("div", "cl-body");
    fixed = el("div", "cl-fixed");
    scroll = el("div", "cl-scroll");
    body.append(fixed, scroll);
    grip = el("div", "cl-grip");
    grip.setAttribute("aria-hidden", "true");
    panel.append(bar, body, grip);
    for (const s of SECTIONS) {
      s.el = s.build(ctx);
      (s.fixed ? fixed : scroll).append(s.el);
    }
    const hint = document.getElementById("plane-hint");
    if (hint) hint.after(panel); else wrap.querySelector("canvas") ? wrap.querySelector("canvas").after(panel) : wrap.append(panel);
    panel.addEventListener("keydown", e => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      const input = panel.querySelector(".cl-search");
      if (document.activeElement === input && input.value) { input.value = ""; setGrep(""); }
      else if (view.pick) ctx.set({ pick: null });
    });
    initDrag(toggle);
    initResize();
  }

  function setOpen(open) {
    prefs.open = open;
    savePrefs();
    update("status");
    place();
    if (open) {
      if (!notesLoaded) fetchNotes();
      fetchList(false);
      if (prefs.graphs) { fetchSeries(); fetchDays(false); }
    }
  }

  function measureBox() {
    const W = wrap.clientWidth, H = wrap.clientHeight;
    const narrow = window.matchMedia && window.matchMedia("(max-width: 720px)").matches;
    const camEl = document.getElementById("camera-controls");
    const flowEl = document.getElementById("flow-panel");
    let cam = null;
    if (camEl) {
      const a = camEl.getBoundingClientRect(), w = wrap.getBoundingClientRect();
      if (a.width) cam = { left: a.left - w.left, bottom: a.bottom - w.top };
    }
    const floors = [];
    const w = wrap.getBoundingClientRect();
    for (const id of ["closed-panel", "ships-panel"]) {
      const f = document.getElementById(id);
      if (!f || f.hidden) continue;
      const a = f.getBoundingClientRect();
      if (a.width && a.height) floors.push({ left: a.left - w.left, right: a.right - w.left, top: a.top - w.top });
    }
    return { W, H, narrow, collapsed: !prefs.open, chipW: prefs.open ? 230 : bar.scrollWidth + 2, cam, floors,
      flowW: flowEl && !flowEl.hidden ? flowEl.offsetWidth : 0 };
  }
  function place() {
    if (!panel || panel.hidden) return;
    panel.classList.toggle("cl-open", prefs.open);
    const p = C.placePanel(prefs.geo, measureBox());
    const st = panel.style;
    if (!p) { st.left = st.top = st.width = st.height = st.maxHeight = ""; return; }
    st.left = p.x + "px";
    st.top = p.y + "px";
    st.width = prefs.open ? p.w + "px" : "";
    st.height = prefs.open && p.h !== null ? p.h + "px" : "";
    st.maxHeight = p.maxH + "px";
  }
  function scheduleRedraw() {
    clearTimeout(redrawTimer);
    redrawTimer = setTimeout(() => { place(); if (prefs.open && prefs.graphs) { update("series"); update("days"); } }, 50);
  }

  let dragMoved = false;
  function initDrag(toggle) {
    // Before the 4 px threshold the pointer is not captured (so a click still reaches the toggle); the move and up
    // listeners sit on the window, so leaving the bar or releasing elsewhere always ends the gesture. Past the
    // threshold the bar captures the pointer.
    let start = null;
    const move = e => {
      if (!start || e.pointerId !== start.id) return;
      if ((e.buttons & 1) === 0) { end(e); return; }
      const dx = e.clientX - start.px, dy = e.clientY - start.py;
      if (!dragMoved && Math.hypot(dx, dy) <= 4) return;
      if (!dragMoved) { dragMoved = true; try { bar.setPointerCapture(e.pointerId); } catch (err) { /* gone */ } }
      prefs.geo.x = Math.max(0, Math.round(start.x + dx));
      prefs.geo.y = Math.max(0, Math.round(start.y + dy));
      place();
    };
    const end = e => {
      if (!start || e.pointerId !== start.id) return;
      start = null;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", end);
      try { if (bar.hasPointerCapture(e.pointerId)) bar.releasePointerCapture(e.pointerId); } catch (err) { /* gone */ }
      if (dragMoved) {
        savePrefs();
        setTimeout(() => { dragMoved = false; }, 0);
      }
    };
    bar.addEventListener("pointerdown", e => {
      if (e.button !== 0 || (e.target.closest("button") && e.target.closest("button") !== toggle)) return;
      if (window.matchMedia && window.matchMedia("(max-width: 720px)").matches) return;
      const p = C.placePanel(prefs.geo, measureBox());
      if (!p) return;
      if (start) end({ pointerId: start.id });
      start = { px: e.clientX, py: e.clientY, x: p.x, y: p.y, id: e.pointerId };
      dragMoved = false;
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
    });
    bar.addEventListener("dblclick", e => {
      if (e.target.closest("button")) return;
      prefs.geo = { x: null, y: null, w: null, h: null };
      savePrefs();
      place();
      scheduleRedraw();
    });
  }
  function initResize() {
    let start = null;
    grip.addEventListener("pointerdown", e => {
      if (e.button !== 0) return;
      e.preventDefault();
      const r = panel.getBoundingClientRect(), p = C.placePanel(prefs.geo, measureBox());
      if (!p) return;
      start = { px: e.clientX, py: e.clientY, w: r.width, h: r.height, id: e.pointerId };
      if (prefs.geo.x === null) { prefs.geo.x = p.x; prefs.geo.y = p.y; }
      try { grip.setPointerCapture(e.pointerId); } catch (err) { /* gone */ }
    });
    grip.addEventListener("pointermove", e => {
      if (!start || e.pointerId !== start.id) return;
      if ((e.buttons & 1) === 0) { end(e); return; }
      prefs.geo.w = Math.round(Math.max(360, start.w + e.clientX - start.px));
      prefs.geo.h = Math.round(Math.max(160, start.h + e.clientY - start.py));
      place();
      scheduleRedraw();
    });
    function end(e) {
      if (!start || e.pointerId !== start.id) return;
      start = null;
      savePrefs();
    }
    grip.addEventListener("pointerup", end);
    grip.addEventListener("pointercancel", end);
  }

  // ---- the view and what depends on it
  const ctx = {
    view, data,
    get plane() { return plane(); },
    get filters() { return filters(); },
    set(patch) {
      const before = { ...view };
      Object.assign(view, patch);
      if ("range" in patch || "day" in patch || "bucket" in patch) { view.pick = null; pickAnchor = null; }
      if ("range" in patch) view.day = null;
      savePrefs();
      if (view.pick && JSON.stringify(view.pick) !== JSON.stringify(before.pick)) scrollToList = true;
      if (C.listNeedsFetch(before, view)) fetchList(false);
      const seriesChanged = ["range", "day", "kind", "major", "grep", "bucket"]
        .some(k => JSON.stringify(before[k]) !== JSON.stringify(view[k]));
      if (seriesChanged && prefs.graphs) fetchSeries();
      if ("fold" in patch) update("list");
      if ("metric" in patch) { update("series"); update("days"); }
      update("view");
    },
  };
  function setGrep(text) { if (text !== view.grep) ctx.set({ grep: text }); }

  function update(what) {
    if (!panel) return;
    if (what === "status") drawBar();
    for (const s of SECTIONS) s.update(ctx, what);
    if (what !== "view" && what !== "status") return;
    place();
  }

  // ---- title bar / chip
  function drawBar() {
    const [toggle, squares, status, refreshBtn] = bar.children;
    toggle.setAttribute("aria-expanded", String(prefs.open));
    toggle.firstChild.textContent = prefs.open ? "▾" : "▸";
    body.hidden = !prefs.open;
    grip.hidden = !prefs.open;
    refreshBtn.hidden = !prefs.open;
    const st = data.status;
    squares.replaceChildren();
    status.replaceChildren();
    if (!st) { status.textContent = offline ? "offline" : "loading…"; return; }
    let newest = null;
    for (const k of [...st.kinds].sort((x, y) => (x.kind < y.kind ? -1 : x.kind > y.kind ? 1 : 0))) {
      const sev = k.last ? C.severity(k.last.major, k.last.small) : "quiet";
      squares.append(square(SEV_CLASS[sev], `${k.kind} · newest ${k.last ? C.fmtWhen(k.last.ts, st.now) : "none"} · ${sev}`));
      if (k.last && (!newest || k.last.ts > newest)) newest = k.last.ts;
    }
    if (offline) { status.textContent = "offline"; return; }
    if (!newest) { status.textContent = "no checks in 24h"; return; }
    const text = `${C.fmtWhen(newest, st.now)} · ${st.majorRows} with major in 24h`;
    if (st.majorRows > 0) {
      const b = button("cl-alert", null, () => {
        if (!prefs.open) setOpen(true);
        ctx.set({ major: true, range: "24h", day: null });
      }, "Show the checks with major findings");
      b.append(square("cl-sev-2"), document.createTextNode(text));
      status.append(b);
    } else {
      status.textContent = text;
    }
  }

  // ---- sections
  const summarySection = {
    id: "summary", fixed: true,
    build() { return el("div", "cl-summary"); },
    update(c, what) {
      if (what !== "list" && what !== "view") return;
      const host = this.el, s = data.summary;
      host.replaceChildren();
      if (!s) return;
      const chosen = view.kind;
      for (const k of s.kinds) {
        const isOther = k.kind === "other" && s.kinds[s.kinds.length - 1] === k;
        const cell = isOther ? el("div", "cl-cell") : button("cl-cell", null, () => ctx.set({ kind: chosen === k.kind ? "" : k.kind }));
        if (!isOther) cell.setAttribute("aria-pressed", String(chosen === k.kind));
        cell.setAttribute("aria-label", `${k.kind}: ${k.n} checks, ${k.majorRows} with major findings`);
        if (chosen && chosen !== k.kind) cell.classList.add("cl-dim");
        stripe(cell, k.kind);
        const top = el("span", "cl-cell-top");
        top.append(el("span", "cl-cell-k", k.kind), el("span", "cl-cell-n", k.n));
        if (k.majorRows > 0) {
          const badge = el("span", "cl-cell-badge");
          badge.title = `${k.majorRows} ${k.majorRows === 1 ? "check" : "checks"} with a major finding`;
          badge.append(square("cl-sev-2"), document.createTextNode(String(k.majorRows)));
          top.append(badge);
        }
        cell.append(top, sparkline(k));
        host.append(cell);
      }
      if (s.states) {
        const st = s.states;
        const cell = button("cl-cell", null, () => ctx.set({ kind: chosen === "ds" ? "" : "ds" }));
        cell.setAttribute("aria-pressed", String(chosen === "ds"));
        cell.setAttribute("aria-label", `state: ${st.n} checks with a state`);
        if (chosen && chosen !== "ds") cell.classList.add("cl-dim");
        const top = el("span", "cl-cell-top");
        top.append(el("span", "cl-cell-k", "state"), el("span", "cl-cell-n", st.n));
        const line = el("span", "cl-cell-state");
        if (st.last) {
          line.append(square(STATE_CLASS.get(st.last.cls) || "cl-st-other"), el("span", null, C.classWord(st.last.cls)));
          line.title = st.last.text;
        }
        cell.append(top, line);
        host.append(cell);
      }
    },
  };
  function sparkline(k) {
    const s = svg("svg", { viewBox: "0 0 96 18", preserveAspectRatio: "none", "aria-hidden": "true" }, "cl-spark");
    const max = Math.max(1, ...k.spark);
    k.spark.forEach((n, i) => {
      if (!n) return;
      const h = Math.max(2, Math.round(16 * n / max));
      s.append(svg("rect", { x: i * 4, y: 18 - h, width: 3, height: h }, SEV_BY_NUM[k.sev[i] || 0]));
    });
    return s;
  }

  const filterSection = {
    id: "filters", fixed: true,
    build() {
      const host = el("div", "cl-filters");
      const seg = el("span", "pf-seg cl-range");
      for (const r of C.RANGES) {
        const b = button(null, r, () => ctx.set({ range: r, day: null }));
        b.dataset.range = r;
        seg.append(b);
      }
      this.dayChip = el("span", "cl-chip");
      this.major = button("cl-toggle-btn", "Major only", () => ctx.set({ major: !view.major }));
      this.fold = button("cl-toggle-btn", "Fold repeats", () => ctx.set({ fold: !view.fold }));
      const input = el("input", "cl-search");
      Object.assign(input, { type: "search", maxLength: 200, spellcheck: false, autocomplete: "off", placeholder: "search (regex)" });
      input.setAttribute("aria-label", "Search the check replies (regular expression)");
      let timer = null;
      input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(() => setGrep(input.value), TYPE_MS); });
      this.input = input;
      this.seg = seg;
      host.append(seg, this.dayChip, this.major, this.fold, input);
      return host;
    },
    update(c, what) {
      if (what !== "view" && what !== "list") return;
      for (const b of this.seg.children) b.setAttribute("aria-pressed", String(!view.day && b.dataset.range === view.range));
      this.dayChip.replaceChildren();
      this.dayChip.hidden = !view.day;
      if (view.day) {
        this.dayChip.append(el("span", null, C.fmtDays(view.day.from, view.day.to, today())),
          button("cl-x", "✕", () => ctx.set({ day: null }), "Back to the range"));
      }
      this.major.setAttribute("aria-pressed", String(view.major));
      this.fold.setAttribute("aria-pressed", String(view.fold));
      const bad = listError === "bad pattern";
      if (bad) this.input.setAttribute("aria-invalid", "true"); else this.input.removeAttribute("aria-invalid");
    },
  };

  const graphsSection = {
    id: "graphs",
    build() {
      const host = el("div", "cl-section cl-graphs");
      const head = el("div", "cl-fold-head");
      const toggle = button("fold-bar", null, () => {
        prefs.graphs = !prefs.graphs;
        savePrefs();
        if (prefs.graphs) { fetchSeries(); fetchDays(false); }
        this.draw();
      });
      toggle.append(el("span", "fold-caret", "▸"), el("span", null, "Graphs"));
      this.toggle = toggle;
      this.metric = el("span", "pf-seg cl-seg");
      this.metric.setAttribute("aria-label", "Metric");
      for (const m of C.METRICS) {
        const b = button(null, METRIC_WORD.get(m), () => ctx.set({ metric: m }));
        b.dataset.v = m;
        this.metric.append(b);
      }
      this.bucket = el("span", "pf-seg cl-seg");
      this.bucket.setAttribute("aria-label", "Bucket size");
      for (const m of C.BUCKETS) {
        const b = button(null, BUCKET_WORD.get(m), () => ctx.set({ bucket: m }));
        b.dataset.v = m;
        this.bucket.append(b);
      }
      head.append(toggle, this.metric, this.bucket);
      this.body = el("div", "fold-body cl-graphs-body");
      host.append(head, this.body);
      return host;
    },
    draw() {
      const open = prefs.graphs;
      this.toggle.setAttribute("aria-expanded", String(open));
      this.toggle.firstChild.textContent = open ? "▾" : "▸";
      this.metric.hidden = this.bucket.hidden = !open;
      for (const b of this.metric.children) b.setAttribute("aria-pressed", String(b.dataset.v === view.metric));
      for (const b of this.bucket.children) b.setAttribute("aria-pressed", String(b.dataset.v === view.bucket));
      this.body.hidden = !open;
      if (!open) { this.body.replaceChildren(); this.hosts = null; for (const ch of CHARTS) ch.active = -1; return; }
      if (!this.hosts) {
        this.hosts = new Map(CHARTS.map(ch => [ch.id, el("div", "cl-chart")]));
        this.body.replaceChildren(...this.hosts.values());
      }
      for (const ch of CHARTS) {
        const d = data[ch.needs];
        const host = this.hosts.get(ch.id);
        if (!d) { host.replaceChildren(el("div", "cl-muted", "loading…")); host.clSig = ""; continue; }
        const sig = JSON.stringify([d, view.metric, view.kind, view.pick, view.day, view.range, view.grep, view.major,
          today(), host.clientWidth]);
        if (host.clSig === sig) continue;
        host.clSig = sig;
        ch.draw(host, d, ctx);
      }
    },
    update(c, what) {
      if (["series", "days", "view"].includes(what) || what === "status") this.draw();
    },
  };

  const listSection = {
    id: "list",
    build() {
      const host = el("div", "cl-list");
      this.head = el("div", "cl-list-head");
      this.items = el("div", "cl-items");
      this.foot = el("div", "cl-foot");
      host.append(this.head, this.items, this.foot);
      return host;
    },
    update(c, what) {
      if (what !== "list" && what !== "view") return;
      const host = this.el;
      host.classList.toggle("cl-busy", listBusy || !!listError);
      this.drawHead();
      const l = data.list;
      if (!l) { this.items.replaceChildren(el("div", "cl-muted", "loading…")); this.foot.replaceChildren(); this.sig = ""; return; }
      if (listBusy && what === "list" && this.drawnKey === listKey() + view.fold) return;
      const sig = JSON.stringify([listKey(), view.fold, listRows.map(r => r.id), l.days, listMore && !!listNext, today()]);
      if (sig === this.sig) return;
      this.sig = sig;
      const focused = document.activeElement && this.items.contains(document.activeElement)
        ? document.activeElement.closest(".cl-row") : null;
      const focusId = focused ? focused.dataset.id : null;
      this.drawItems(l);
      if (focusId) for (const row of this.items.querySelectorAll(".cl-row")) if (row.dataset.id === focusId) { row.focus({ preventScroll: true }); break; }
    },
    drawHead() {
      this.drawHeadParts();
      if (scroll) scroll.style.setProperty("--cl-head-h", this.head.offsetHeight + "px");
    },
    drawHeadParts() {
      const l = data.list;
      this.head.replaceChildren();
      if (listError) { this.head.append(el("span", "cl-error", listError)); return; }
      if (!l) return;
      if (l.grep === "slow") {
        this.head.append(el("span", "cl-error", "search timed out: narrow the range or simplify the pattern"));
      } else {
        this.head.append(el("span", null, `${l.total} checks · ${l.majors} major findings · ${l.smalls} small findings`));
      }
      if (view.pick) {
        const chip = el("span", "cl-chip");
        chip.append(el("span", null, C.fmtSpan(view.pick.since, view.pick.until)),
          button("cl-x", "✕", () => ctx.set({ pick: null }), "Show the whole range"));
        this.head.append(chip);
      }
      if (freshWaiting) {
        const n = C.countNew(freshWaiting.rows, listRows.length ? listRows[0].id : null);
        this.head.append(button("cl-new", `${n} new ↑`, () => {
          applyFresh(freshWaiting, true);
          update("list");
          scroll.scrollTop = listTop();
        }));
      }
    },
    drawItems(l) {
      this.drawnKey = listKey() + view.fold;
      const days = new Map(l.days.map(d => [d.day, d]));
      const groups = C.groupDays(C.foldRuns(listRows, view.fold));
      const frag = document.createDocumentFragment();
      for (const g of groups) {
        const d = days.get(g.day);
        const n = d ? d.n : g.entries.reduce((a, e) => a + e.rows.length, 0);
        let text = `${C.fmtDay(g.day, today())} · ${n} checks`;
        if (d && d.majors) text += ` · ${d.majors} major findings`;
        frag.append(el("div", "cl-day", text));
        for (const e of g.entries) frag.append(e.rows.length > 1 ? runItem(e) : checkItem(e.rows[0]));
      }
      this.items.replaceChildren(frag);
      this.foot.replaceChildren();
      if (!listRows.length) { this.items.replaceChildren(el("div", "cl-muted cl-empty", "No checks match.")); return; }
      if (listMore && listNext) this.foot.append(button("cl-more", "Load older", () => fetchList(true)));
      else this.foot.append(el("div", "cl-muted", "start of range"));
    },
  };

  function rowGrid(r, extra) {
    const line = el("div", "cl-row");
    line.dataset.id = String(r.id);
    line.setAttribute("role", "button");
    line.tabIndex = 0;
    const kind = el("span", "cl-kind", r.kind);
    kind.title = r.kind;
    stripe(kind, r.kind);
    const tally = el("span", "cl-tally");
    if (extra) tally.append(el("span", "cl-runchip", extra), document.createTextNode(" "));
    tally.append(document.createTextNode(r.tally || (r.lines[0] || "")));
    tally.title = r.tally;
    const badges = el("span", "cl-badges");
    if (r.major) badges.append(el("span", "cl-badge cl-badge-major", `${r.major} major`));
    if (r.small) badges.append(el("span", "cl-badge cl-badge-small", `${r.small} small`));
    if (r.state) {
      const b = el("span", "cl-statebadge");
      b.append(square(STATE_CLASS.get(r.cls) || "cl-st-other"), el("span", null, C.classWord(r.cls)));
      b.title = r.state;
      badges.append(b);
    }
    line.append(el("span", "cl-time", C.fmtClock(r.ts)), kind, tally, badges);
    return line;
  }
  function toggler(line, isOpen, onToggle) {
    line.setAttribute("aria-expanded", String(isOpen));
    const go = () => onToggle();
    line.addEventListener("click", go);
    line.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
  }
  function checkItem(r) {
    const box = el("div", "cl-check");
    const line = rowGrid(r);
    const isOpen = openRows.has(r.id);
    toggler(line, isOpen, () => {
      if (openRows.has(r.id)) openRows.delete(r.id); else openRows.add(r.id);
      const next = checkItem(r);
      box.replaceWith(next);
      next.firstChild.focus({ preventScroll: true });
    });
    box.append(line);
    if (isOpen) box.append(linesBlock(r));
    return box;
  }
  function runItem(e) {
    const rows = e.rows, newest = rows[0], oldest = rows[rows.length - 1];
    const box = el("div", "cl-check cl-run");
    const line = rowGrid(newest, `×${rows.length} from ${C.fmtClock(oldest.ts)}`);
    const isOpen = rows.some(r => openRuns.has(r.id));
    toggler(line, isOpen, () => {
      if (isOpen) rows.forEach(r => openRuns.delete(r.id)); else rows.forEach(r => openRuns.add(r.id));
      const next = runItem(e);
      box.replaceWith(next);
      next.firstChild.focus({ preventScroll: true });
    });
    box.append(line);
    if (isOpen) {
      const inner = el("div", "cl-run-rows");
      for (const r of rows) inner.append(checkItem(r));
      box.append(inner);
    }
    return box;
  }
  function linesBlock(r) {
    const block = el("div", "cl-lines");
    r.lines.forEach((text, i) => {
      const line = el("div", i === 0 ? "cl-line cl-muted" : "cl-line");
      appendWithLinks(line, text);
      block.append(line);
    });
    if (r.cut > 0) block.append(el("div", "cl-line cl-muted", `… ${r.cut} more lines not shown`));
    return block;
  }
  // Agent links: a token that prefixes the session id of exactly one agent on the plane becomes a button.
  function appendWithLinks(node, text) {
    const p = plane();
    const tokens = p && typeof p.findAgent === "function" ? C.agentTokens(text) : [];
    const found = new Map();
    for (const t of tokens) {
      let hit = null;
      try { hit = p.findAgent(t); } catch (e) { hit = null; }
      if (hit && typeof hit.id === "string") found.set(t.toLowerCase(), hit);
    }
    if (!found.size) { node.textContent = text; return; }
    for (const piece of C.splitByTokens(text, [...found.keys()])) {
      const hit = piece.token ? found.get(piece.token.toLowerCase()) : null;
      if (!hit) { node.append(document.createTextNode(piece.text)); continue; }
      const b = button("cl-agent", piece.text, e => { e.stopPropagation(); try { p.focusAgent(hit.id); } catch (err) { /* gone */ } },
        `Show ${String(hit.name).slice(0, 80)} on the plane`);
      node.append(b);
    }
  }

  const notesSection = {
    id: "notes",
    build() {
      const host = el("div", "cl-section cl-notes");
      host.hidden = true;
      const toggle = button("fold-bar", null, () => {
        prefs.notes = !prefs.notes;
        savePrefs();
        if (prefs.notes && !notesLoaded) fetchNotes();
        this.update(ctx, "notes");
      });
      toggle.append(el("span", "fold-caret", "▸"), el("span", null, "Notes"));
      this.toggle = toggle;
      this.body = el("div", "fold-body");
      host.append(toggle, this.body);
      return host;
    },
    update(c, what) {
      if (what !== "notes") return;
      const n = data.notes;
      const has = !!n && (n.changelog.length > 0 || n.digests.length > 0);
      this.el.hidden = !has;
      if (!has) return;
      this.toggle.setAttribute("aria-expanded", String(prefs.notes));
      this.toggle.firstChild.textContent = prefs.notes ? "▾" : "▸";
      this.body.hidden = !prefs.notes;
      this.body.replaceChildren();
      if (!prefs.notes) return;
      if (n.digests.length) {
        const row = el("div", "cl-digests");
        row.append(el("span", "cl-label", "Digests"));
        for (const d of n.digests) {
          const b = button(null, C.fmtDay(d, today()), () => { digestDay = digestDay === d ? null : d; if (digestDay) fetchNotes(d); else update("notes"); });
          b.setAttribute("aria-pressed", String(digestDay === d));
          row.append(b);
        }
        this.body.append(row);
        if (digestDay) {
          const dg = data.digest && data.digest.day === digestDay ? data.digest : null;
          const text = el("div", "cl-digest", dg ? dg.text + (dg.cut ? "\n…" : "") : "loading…");
          text.tabIndex = 0;
          this.body.append(text);
        }
      }
      for (const e of n.changelog) {
        const item = el("div", "cl-entry");
        item.append(el("div", "cl-muted cl-small", e.at), el("div", "cl-entry-text", e.text));
        this.body.append(item);
      }
    },
  };

  // ---- charts
  const timeline = {
    id: "timeline", needs: "series", active: -1,
    draw(host, s) {
      const hadFocus = host.contains(document.activeElement), keep = hadFocus ? this.active : -1;
      this.active = -1;
      host.replaceChildren();
      const width = Math.floor(host.clientWidth || (scroll ? scroll.clientWidth - 24 : 0));
      const count = s.bucket.count, cols = count;
      const readout = el("div", "cl-readout");
      readout.setAttribute("role", "status");
      const r1 = el("div", "cl-readout-line cl-readout-wrap"), r2 = el("div", "cl-readout-line");
      readout.append(r1, r2);
      if (!count || width < 120 || !s.kinds.length) {
        host.append(el("div", "cl-muted", "No checks in this range."));
        return;
      }
      const GUT = 64, LANE = 30, FLAG = 6, AREA = 22, SROW = 14, AXIS = 18;
      const plotW = width - GUT - 4;
      const lay = C.barLayout(count, plotW);
      const key = METRIC_KEY.get(view.metric) || "n";
      const values = s[key];
      let max = 0;
      for (const lane of values) for (const v of lane) if (v > max) max = v;
      const present = s.state ? C.CLASSES.filter(cl => s.state.cls.includes(cl)) : [];
      const lanesH = s.kinds.length * LANE;
      const stateTop = lanesH + (present.length ? 4 : 0);
      const height = stateTop + present.length * SROW + AXIS;
      const g = svg("svg", { width, height, viewBox: `0 0 ${width} ${height}` }, "cl-timeline");
      const xOf = i => GUT + i * lay.slot;
      const hover = svg("rect", { x: 0, y: 0, width: 0, height: stateTop + present.length * SROW }, "cl-col-hover");
      const picked = svg("rect", { x: 0, y: 0, width: 0, height: stateTop + present.length * SROW }, "cl-col-pick");
      g.append(hover, picked);
      const start = C.minuteOf(s.bucket.start), size = s.bucket.minutes;
      // picked columns
      if (view.pick && start !== null) {
        let a = -1, b = -1;
        for (let i = 0; i < count; i++) if (C.pickCovers(view.pick, start + i * size, size)) { if (a < 0) a = i; b = i; }
        if (a >= 0) { picked.setAttribute("x", xOf(a)); picked.setAttribute("width", (b - a + 1) * lay.slot); }
      }
      s.kinds.forEach((kind, k) => {
        const top = k * LANE;
        const lane = svg("g", {}, view.kind && view.kind !== "ds" && view.kind !== kind ? "cl-lane cl-lane-dim" : "cl-lane");
        const label = svg("text", { x: GUT - 6, y: top + FLAG + AREA - 6, "text-anchor": "end" }, "cl-axis-label");
        label.textContent = C.clip(kind, 8);
        const title = svg("title");
        title.textContent = kind;
        label.append(title);
        lane.append(label, svg("line", { x1: GUT, x2: width - 4, y1: top + FLAG + AREA + 0.5, y2: top + FLAG + AREA + 0.5 }, "cl-base"));
        const barCls = view.metric === "majors" ? "cl-bar-major" : view.metric === "smalls" ? "cl-bar-small" : "cl-bar-checks";
        for (let i = 0; i < count; i++) {
          const v = values[k][i];
          const x = xOf(i) + (lay.slot - lay.bar) / 2;
          if (v > 0 && max > 0) {
            const h = Math.max(2, Math.round(AREA * v / max));
            lane.append(svg("rect", { x, y: top + FLAG + AREA - h, width: lay.bar, height: h }, barCls));
          }
          if (view.metric === "checks") {
            const fx = xOf(i) + (lay.slot - Math.min(5, Math.max(1, lay.slot))) / 2, fw = Math.min(5, Math.max(1, lay.slot));
            if (s.majors[k][i] > 0) lane.append(svg("rect", { x: fx, y: top, width: fw, height: 5 }, "cl-flag-major"));
            else if (s.smalls[k][i] > 0) lane.append(svg("rect", { x: fx, y: top + 2, width: fw, height: 2 }, "cl-flag-small"));
          }
        }
        g.append(lane);
      });
      present.forEach((cl, j) => {
        const top = stateTop + j * SROW;
        const label = svg("text", { x: GUT - 6, y: top + 11, "text-anchor": "end" }, "cl-axis-label");
        label.textContent = C.CLASS_SHORT[C.classIndex(cl)];
        g.append(label);
        for (const run of C.bandRuns(s.state.cls)) {
          if (run.cls !== cl) continue;
          g.append(svg("rect", { x: xOf(run.from), y: top + 3, width: Math.max(1, (run.to - run.from) * lay.slot), height: 8 },
            "cl-band " + STATE_CLASS.get(cl)));
        }
      });
      const axisY = stateTop + present.length * SROW;
      g.append(svg("line", { x1: GUT, x2: width - 4, y1: axisY + 0.5, y2: axisY + 0.5 }, "cl-base"));
      if (start !== null) {
        for (const t of C.axisTicks(start, size, count, 6)) {
          const x = xOf(t.at);
          if (x > width - 20) continue;
          const tx = svg("text", { x, y: axisY + 14, "text-anchor": x < GUT + 20 ? "start" : "middle" }, "cl-axis-label");
          tx.textContent = t.label;
          g.append(svg("line", { x1: x, x2: x, y1: axisY, y2: axisY + 3 }, "cl-base"), tx);
        }
      }
      const unit = BUCKET_TEXT.get(size) || `${size} min`;
      const idle = () => {
        let t = `${METRIC_WORD.get(view.metric)} per ${unit} · tallest bar ${max} · click a column to list it`;
        if (s.bucket.coarsened) t += ` (${s.bucket.requested} is too fine for this range)`;
        r1.textContent = t;
        r2.replaceChildren(square("cl-sev-2"), document.createTextNode(" major   "), el("span", "cl-dash"), document.createTextNode(" small"));
      };
      const describe = i => {
        if (start === null) return;
        const a = C.tsOf(start + i * size), b = C.tsOf(start + (i + 1) * size);
        let n = 0, mj = 0, sm = 0;
        const parts = [];
        s.kinds.forEach((kind, k) => { n += s.n[k][i]; mj += s.majors[k][i]; sm += s.smalls[k][i]; if (s.n[k][i]) parts.push(`${kind} ${s.n[k][i]}`); });
        r1.textContent = [`${C.fmtDay(C.dayOf(a), today())} ${C.fmtSpan(a, b)}`, `${n} checks`, `${mj} major`, `${sm} small`, ...parts].join(" · ");
        const cl = s.state && s.state.cls[i];
        r2.textContent = cl ? `state ${C.classWord(cl)}: ${s.state.text[i] || ""}` : "";
        hover.setAttribute("x", xOf(i));
        hover.setAttribute("width", lay.slot);
      };
      const clear = () => { hover.setAttribute("width", 0); idle(); };
      const colAt = e => {
        const r = g.getBoundingClientRect();
        const i = Math.floor((e.clientX - r.left - GUT) / lay.slot);
        return i >= 0 && i < count ? i : -1;
      };
      const pickCol = (i, extend) => {
        if (start === null || i < 0) return;
        const a = start + i * size;
        if (!extend && view.pick && C.pickCovers(view.pick, a, size) && C.minuteOf(view.pick.until) - C.minuteOf(view.pick.since) === size) {
          pickAnchor = null;
          ctx.set({ pick: null });
          return;
        }
        if (extend && pickAnchor !== null) {
          const lo = Math.min(pickAnchor, a), hi = Math.max(pickAnchor, a) + size;
          ctx.set({ pick: { since: C.tsOf(lo), until: C.tsOf(hi) } });
          return;
        }
        pickAnchor = a;
        ctx.set({ pick: { since: C.tsOf(a), until: C.tsOf(a + size) } });
      };
      g.addEventListener("pointermove", e => { const i = colAt(e); if (i < 0) clear(); else describe(i); });
      g.addEventListener("pointerleave", () => { if (this.active >= 0) describe(this.active); else clear(); });
      g.addEventListener("click", e => pickCol(colAt(e), e.shiftKey));
      const box = el("div", "cl-chart-box");
      box.tabIndex = 0;
      box.setAttribute("role", "group");
      box.setAttribute("aria-label", `Timeline: ${METRIC_WORD.get(view.metric).toLowerCase()} per ${unit} for each kind, and states. Left and Right move, Enter picks, Escape clears.`);
      box.addEventListener("keydown", e => {
        const moves = { ArrowLeft: -1, ArrowRight: 1 };
        if (e.key in moves) this.active = Math.min(count - 1, Math.max(0, (this.active < 0 ? count : this.active) + moves[e.key]));
        else if (e.key === "Home") this.active = 0;
        else if (e.key === "End") this.active = count - 1;
        else if ((e.key === "Enter" || e.key === " ") && this.active >= 0) { e.preventDefault(); pickCol(this.active, e.shiftKey); return; }
        else if (e.key === "Escape") { if (view.pick) { e.stopPropagation(); ctx.set({ pick: null }); } return; }
        else return;
        e.preventDefault();
        describe(this.active);
      });
      box.addEventListener("blur", () => { if (box.isConnected) { this.active = -1; clear(); } });
      box.append(g);
      host.append(box, readout);
      idle();
      if (hadFocus) {
        box.focus({ preventScroll: true });
        if (keep >= 0 && keep < cols) { this.active = keep; describe(keep); }
      }
    },
  };

  const dayStrip = {
    id: "dayStrip", needs: "days", active: -1,
    draw(host, d) {
      const hadFocus = host.contains(document.activeElement), keep = hadFocus ? this.active : -1;
      this.active = -1;
      host.replaceChildren();
      const width = Math.floor(host.clientWidth || (scroll ? scroll.clientWidth - 24 : 0));
      if (!d.first || !d.last || width < 60) return;
      const all = [];
      for (let day = d.first, i = 0; day && day <= d.last && i < 400; day = C.addDays(day, 1), i++) all.push(day);
      const byDay = new Map(d.days.map(x => [x.day, x]));
      const step = Math.min(24, Math.max(4, Math.floor(width / Math.max(1, all.length))));
      const fit = Math.max(1, Math.floor(width / step));
      const shown = all.slice(-fit), cols = shown.length;
      const ki = view.kind && view.kind !== "ds" ? d.kinds.indexOf(view.kind) : -1;
      const key = METRIC_KEY.get(view.metric) || "n";
      const valueOf = x => (x ? (ki >= 0 ? x[key][ki] : x[key].reduce((a, b) => a + b, 0)) : 0);
      const majorOf = x => (x ? (ki >= 0 ? x.majors[ki] : x.majors.reduce((a, b) => a + b, 0)) : 0);
      const max = Math.max(0, ...shown.map(day => valueOf(byDay.get(day))));
      const CELL = 20, height = CELL + 4 + 16;
      const g = svg("svg", { width, height, viewBox: `0 0 ${width} ${height}` }, "cl-days");
      const x0 = width - shown.length * step;
      const win = C.windowOf(view, false);
      let lo = "", hi = d.last;
      if (view.day) { lo = view.day.from; hi = view.day.to; }
      else {
        const n = parseInt(win.since, 10), unit = String(win.since).slice(-1);
        const nowMin = C.minuteOf(nowTs());
        if (nowMin !== null) lo = C.dayOf(C.tsOf(nowMin - (unit === "d" ? n * 1440 : n * 60)));
      }
      const hover = svg("rect", { x: 0, y: 0, width: 0, height: CELL }, "cl-col-hover");
      g.append(hover);
      let lastMonth = "";
      shown.forEach((day, i) => {
        const x = x0 + i * step, item = byDay.get(day), v = valueOf(item);
        const heat = item && item.n.some(n => n > 0) ? C.heatStep(v, max) : 0;
        g.append(svg("rect", { x, y: 0, width: Math.max(1, step - 1), height: CELL }, "cl-heat cl-heat-" + heat));
        if (view.metric !== "majors" && majorOf(item) > 0) g.append(svg("rect", { x, y: 0, width: Math.max(1, step - 1), height: 2 }, "cl-cell-major"));
        if (lo && day >= lo && day <= hi) g.append(svg("rect", { x, y: CELL + 1, width: step, height: 2 }, "cl-cover"));
        const month = day.slice(0, 7);
        if (month !== lastMonth) {
          lastMonth = month;
          if (x < width - 24) {
            const t = svg("text", { x, y: CELL + 16 }, "cl-axis-label");
            t.textContent = C.fmtDay(day, day).split(" ")[2] || "";
            g.append(t);
          }
        }
      });
      const readout = el("div", "cl-readout-line");
      readout.setAttribute("role", "status");
      const idle = () => {
        readout.replaceChildren(document.createTextNode(`Days · ${METRIC_WORD.get(view.metric).toLowerCase()} per day · less `));
        for (let i = 1; i <= 5; i++) readout.append(el("span", "cl-heat-key cl-key-" + i));
        let tail = " more · click a day to open it";
        if (view.grep || view.major) tail += " · search and Major only do not apply here";
        readout.append(document.createTextNode(tail));
      };
      const describe = i => {
        const day = shown[i], item = byDay.get(day);
        const parts = [C.fmtDay(day, today())];
        if (item) {
          const sum = a => a.reduce((x, y) => x + y, 0);
          parts.push(`${sum(item.n)} checks`, `${sum(item.majors)} majors`, `${sum(item.smalls)} smalls`);
          d.kinds.forEach((k, j) => { if (item.n[j]) parts.push(`${k} ${item.n[j]}`); });
        } else parts.push("no checks");
        readout.textContent = parts.join(" · ");
        hover.setAttribute("x", x0 + i * step);
        hover.setAttribute("width", step);
      };
      const clear = () => { hover.setAttribute("width", 0); idle(); };
      const colAt = e => {
        const r = g.getBoundingClientRect();
        const i = Math.floor((e.clientX - r.left - x0) / step);
        return i >= 0 && i < shown.length ? i : -1;
      };
      const pickDay = (i, extend) => {
        if (i < 0) return;
        const day = shown[i];
        if (extend && dayAnchor) {
          let from = day < dayAnchor ? day : dayAnchor, to = day < dayAnchor ? dayAnchor : day;
          if (C.minuteOf(to + "T00:00") - C.minuteOf(from + "T00:00") > 99 * 1440) from = C.addDays(to, -99);
          ctx.set({ day: { from, to } });
          return;
        }
        dayAnchor = day;
        ctx.set({ day: { from: day, to: day } });
      };
      g.addEventListener("pointermove", e => { const i = colAt(e); if (i < 0) clear(); else describe(i); });
      g.addEventListener("pointerleave", () => { if (this.active >= 0) describe(this.active); else clear(); });
      g.addEventListener("click", e => pickDay(colAt(e), e.shiftKey));
      const box = el("div", "cl-chart-box");
      box.tabIndex = 0;
      box.setAttribute("role", "group");
      box.setAttribute("aria-label", "Days: one cell per day, newest at the right. Left and Right move, Enter opens a day.");
      box.addEventListener("keydown", e => {
        const moves = { ArrowLeft: -1, ArrowRight: 1 };
        if (e.key in moves) this.active = Math.min(shown.length - 1, Math.max(0, (this.active < 0 ? shown.length : this.active) + moves[e.key]));
        else if (e.key === "Home") this.active = 0;
        else if (e.key === "End") this.active = shown.length - 1;
        else if ((e.key === "Enter" || e.key === " ") && this.active >= 0) { e.preventDefault(); pickDay(this.active, e.shiftKey); return; }
        else return;
        e.preventDefault();
        describe(this.active);
      });
      box.addEventListener("blur", () => { if (box.isConnected) { this.active = -1; clear(); } });
      box.append(g);
      host.append(box, readout);
      idle();
      if (hadFocus) {
        box.focus({ preventScroll: true });
        if (keep >= 0 && keep < cols) { this.active = keep; describe(keep); }
      }
    },
  };

  const SECTIONS = [summarySection, filterSection, graphsSection, notesSection, listSection];
  const CHARTS = [timeline, dayStrip];

  // ---- start
  function show() {
    if (enabled) return;
    enabled = true;
    panel.hidden = false;
    clearInterval(probeTimer);
    update("status");
    update("view");
    place();
    if (prefs.open) setOpen(true);
    clearInterval(refreshTimer);
    refreshTimer = setInterval(() => { if (!document.hidden) refresh(false); }, REFRESH_MS);
    if (watching) return;
    watching = true;
    document.addEventListener("visibilitychange", () => {
      if (enabled && !document.hidden && Date.now() - lastRefresh > REFRESH_MS) refresh(false);
    });
    if (window.ResizeObserver) new ResizeObserver(scheduleRedraw).observe(wrap);
    else window.addEventListener("resize", scheduleRedraw);
    const flow = document.getElementById("flow-panel");
    if (flow) new MutationObserver(scheduleRedraw).observe(flow, { attributes: true, attributeFilter: ["hidden"] });
  }
  // The server turned the check log off (its folder went away): hide, stop refreshing, go back to probing.
  function disable() {
    enabled = false;
    panel.hidden = true;
    clearInterval(refreshTimer);
    refreshTimer = null;
    startProbing();
  }
  function startProbing() {
    clearInterval(probeTimer);
    probeTimer = setInterval(() => { if (!enabled && !document.hidden) probe(); }, PROBE_MS);
  }
  async function probe() {
    try {
      const ok = await fetchStatus();
      if (ok) { lastRefresh = Date.now(); show(); }
    } catch (e) { /* stay hidden */ }
  }

  window.CheckLogPanel = {
    init() {
      if (started || !C) return;
      started = true;
      wrap = document.getElementById("plane-wrap");
      if (!wrap) return;
      loadPrefs();
      build();
      probe();
      startProbing();
    },
    async _refresh() {
      if (!enabled) { await probe(); }
      if (!enabled) return;
      lastRefresh = Date.now();
      const ok = await fetchStatus();
      update("status");
      if (ok === false) return;
      const jobs = [];
      if (prefs.open) {
        jobs.push(fetchList(false));
        if (prefs.graphs) jobs.push(fetchSeries(), fetchDays(true));
        if (prefs.notes || !notesLoaded) jobs.push(fetchNotes());
      }
      await Promise.all(jobs);
    },
    _state() {
      return { enabled, open: !!prefs.open, view: JSON.parse(JSON.stringify(view)),
        counts: { rows: listRows.length, total: data.list ? data.list.total : 0, kinds: data.summary ? data.summary.kinds.length : 0,
          majorRows24h: data.status ? data.status.majorRows : 0 } };
    },
  };
})();
