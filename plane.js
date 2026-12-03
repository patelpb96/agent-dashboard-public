// Plane view: every agent is a dot on one canvas, and everything an agent touches
// (web, documents, tools, messages) is a node it connects to. Non-agent nodes sit on one
// three-dimensional Voronoi field. Runtime endpoints own domains, their subagents stay
// inside those domains, and shared tools/files sit between the domains using them.
(function () {
  const POLL_MS = 1500;
  const WAITS_MS = 5000;
  const LANE_WINDOW_S = 30 * 60;   // the lane diagram covers the last 30 minutes
  const LANES_MAX = 8;
  const MIN_ZOOM = 0.35, MAX_ZOOM = 4;
  const REDUCED = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const KIND_RADIUS = { agent: 8.5, subagent: 6, web: 12, doc: 5, area: 9, tool: 6, msg: 5, skill: 5 };
  const MD_SHELL = 1.4;          // every .md (skills included) sits on an outer shell, this many times the resource shell's radius
  const AGENT_SHELL = 0.5;       // runtime directions sit at this many times the resource shell's radius (sets the dividing planes)
  const FOLD_KEY = "agent-dashboard-folded";
  const OUTLINE_KEY = "agent-dashboard-outline";   // sphere outline opacity, 0..100 percent
  const EDGE_COLOR = { call: "--working", spawn: "--blocked", message: "--done", reports: "--idle" };
  const MAX_LABELS = 40;
  const RECENT_PI_SUBAGENT_SECONDS = 120; // Give fast/completed child runs time to be noticed on the plane.
  const SHIPS_KEY = "plane-ships-open";
  const SHIPS_SHOWN = 50;
  const SHIP_FRESH_S = 120;      // only a ship this recent beams; an old session coming back into view stays quiet
  const BEAM_MS = 1600;          // a beam shoots out and fades over this long
  const BEAM_STILL_MS = 500;     // with reduced motion it just stands at full length this long
  // The only ship text that may become a link: a GitHub pull request URL (the server checks the same).
  const PR_URL = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/;
  const JEV_NODE = "mcp:jev:jev_decide";   // the one node Jev calls land on (graph.py target_of)
  const J = window.JevCircuit || null;      // jev.js: the cue rules; without it the plane simply shows no Jev cues
  const F = window.PlaneFilters || null;    // filters.js: view filters and the cube layout; without it, everything shows
  const VIEW_KEY = "agent-dashboard-view";  // the filter bar's choices, per viewer
  const CUBE_SCALE = 0.62;       // a cube's half-size per sphere radius (layoutScene also shrinks the scene a little on cubes)
  const isAgent = n => n.kind === "agent" || n.kind === "subagent";
  // Lookups keyed by data (runtime ids, kinds) see only a table's own entries, never Object.prototype's.
  const own = (table, key) => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);
  const STATE_COLOR = { blocked: "--blocked", working: "--working", idle: "--idle", done: "--done", other: "--other" };
  const DOMAIN_COLORS = { claude: "#e9a960", claude_code: "#e9a960", "claude-code": "#e9a960",
    codex: "#9a88ff", pi: "#62d1c8", openai: "#6fa8ff", gpt: "#6fa8ff", antigravity: "#ef7fae", deepseek: "#4d6bfe", cloud: "#74c7ec" };
  const OPENAI_MARK = "M22.2819 9.8211a5.9847 5.9847 0 0 0-.5157-4.9108 6.0462 6.0462 0 0 0-6.5098-2.9A6.0651 6.0651 0 0 0 4.9807 4.1818a5.9847 5.9847 0 0 0-3.9977 2.9 6.0462 6.0462 0 0 0 .7427 7.0966 5.98 5.98 0 0 0 .511 4.9107 6.051 6.051 0 0 0 6.5146 2.9001A5.9847 5.9847 0 0 0 13.2599 24a6.0557 6.0557 0 0 0 5.7718-4.2058 5.9894 5.9894 0 0 0 3.9977-2.9001 6.0557 6.0557 0 0 0-.7475-7.0729zm-9.022 12.6081a4.4755 4.4755 0 0 1-2.8764-1.0408l.1419-.0804 4.7783-2.7582a.7948.7948 0 0 0 .3927-.6813v-6.7369l2.02 1.1686a.071.071 0 0 1 .038.052v5.5826a4.504 4.504 0 0 1-4.4945 4.4944zm-9.6607-4.1254a4.4708 4.4708 0 0 1-.5346-3.0137l.142.0852 4.783 2.7582a.7712.7712 0 0 0 .7806 0l5.8428-3.3685v2.3324a.0804.0804 0 0 1-.0332.0615L9.74 19.9502a4.4992 4.4992 0 0 1-6.1408-1.6464zM2.3408 7.8956a4.485 4.485 0 0 1 2.3655-1.9728V11.6a.7664.7664 0 0 0 .3879.6765l5.8144 3.3543-2.0201 1.1685a.0757.0757 0 0 1-.071 0l-4.8303-2.7865A4.504 4.504 0 0 1 2.3408 7.872zm16.5963 3.8558L13.1038 8.364 15.1192 7.2a.0757.0757 0 0 1 .071 0l4.8303 2.7913a4.4944 4.4944 0 0 1-.6765 8.1042v-5.6772a.79.79 0 0 0-.407-.667zm2.0107-3.0231l-.142-.0852-4.7735-2.7818a.7759.7759 0 0 0-.7854 0L9.409 9.2297V6.8974a.0662.0662 0 0 1 .0284-.0615l4.8303-2.7866a4.4992 4.4992 0 0 1 6.6802 4.66zM8.3065 12.863l-2.02-1.1638a.0804.0804 0 0 1-.038-.0567V6.0742a4.4992 4.4992 0 0 1 7.3757-3.4537l-.142.0805L8.704 5.459a.7948.7948 0 0 0-.3927.6813zm1.0976-2.3654l2.602-1.4998 2.6069 1.4998v2.9994l-2.5974 1.4997-2.6067-1.4997Z";
  const GOOGLE_MARK = "M12.48 10.92v3.28h7.84c-.24 1.84-.853 3.187-1.787 4.133-1.147 1.147-2.933 2.4-6.053 2.4-4.827 0-8.6-3.893-8.6-8.72s3.773-8.72 8.6-8.72c2.6 0 4.507 1.027 5.907 2.347l2.307-2.307C18.747 1.44 16.133 0 12.48 0 5.867 0 .307 5.387.307 12s5.56 12 12.173 12c3.573 0 6.267-1.173 8.373-3.36 2.16-2.16 2.84-5.213 2.84-7.667 0-.76-.053-1.467-.173-2.053H12.48z";
  let openaiMarkPath = null, googleMarkPath = null;
  try {
    if (typeof Path2D === "function") {
      openaiMarkPath = new Path2D(OPENAI_MARK);
      googleMarkPath = new Path2D(GOOGLE_MARK);
    }
  } catch (e) { /* text marks below remain available if vector paths are unsupported */ }

  const canvas = document.getElementById("plane");
  const wrap = document.getElementById("plane-wrap");
  const ctx = canvas.getContext("2d");
  let active = false;
  let nodes = new Map();      // id -> node (sim state + display position)
  let edges = new Map();      // key -> edge
  let hover = null;           // node under the pointer
  let pointer = null;         // canvas pixel coordinates
  let drag = null;            // rotate or pan gesture
  let dragged = false;        // the last pointer gesture moved, so its click is ignored
  let view = { x: 0, y: 0, k: 1, yaw: -0.42, pitch: 0.42 };
  let cameraTargetId = null;  // node the camera orbits around after centering
  let colors = {};
  let width = 0, height = 0, dpr = 1;
  let sceneRadius = 260;
  let agentWander = 0.35;      // radians an agent may slide from its spot on its runtime's sphere
  let agentSpacingPx = 20;     // agents closer than this push apart
  let domainBalls = new Map(); // runtime -> {center, radius}: the small sphere its agents sit on
  let clusterLabels = [];     // [{key, x, y, w, h}] drawn this frame, for clicks
  let hoverLabel = null;
  const folded = new Set(loadFolded());   // cluster keys combined into one node
  let domainSites = new Map();
  let domainMeta = new Map();
  let simAlpha = 1;           // simulation heat: raised by new data, cooled every frame so the plane settles
  let selectedKey = null;     // edge clicked for the flow view
  let selectedAgent = null;   // agent clicked for its lanes; its lines stay visible while selected
  let selectedItems = new Map(); // ctrl-click selection for agent/resource details
  let flowTimer = null, waitsTimer = null;
  let panel = null, waitsPanel = null, closedPanel = null;
  let onStats = () => {};
  let closedOpen = false;
  try { closedOpen = localStorage.getItem("plane-closed-open") === "1"; } catch (e) { /* storage blocked */ }
  let lanesOpen = true, waitsOpen = true;
  let onOpen = () => {}, onWatch = () => {};
  let beams = [];             // ship beams in flight: {id, color, born, reach, width}
  let shipsSeen = new Set();  // ship ids already taken in, so only new ones beam
  let shipsPrimed = false;    // the first poll takes in history without beaming, so a reload replays nothing
  let shipsPanel = null, shipsKey = "", shipWhen = [];
  let agentNames = new Map(); // every agent the server knows, closed ones too, for the Ships list
  let shipsOpen = false;
  try { shipsOpen = localStorage.getItem(SHIPS_KEY) === "1"; } catch (e) { /* storage blocked */ }
  let jevState = J ? J.emptyJev() : null;   // Jev calls seen and the cues showing (jev.js)
  let jevLineEl = null, jevLineText = "";
  let viewState = loadView();  // filter bar: hidden runtimes and models, Tools & files mode, layout (filters.js)
  let serverNow = 0;           // generatedAt of the last payload: the clock "Active" is measured against
  let activeWindow = F ? F.ACTIVE_WINDOW_S : 120;   // the server's activity window (graph.py ACTIVE_S)
  let jevKeep = false;         // a Jev cue from a shown agent is showing, so the Jev node stays on the plane
  let filterCount = { count: 0, total: 0 };
  let cubeHalves = { inner: 60, mid: 120, outer: 170 };
  let filterBar = null;        // the filter bar's elements, once init has found them

  const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  function readColors() {
    colors = { bg: css("--panel"), ink: css("--ink"), muted: css("--muted"), line: css("--line"), accent: css("--accent"), chip: css("--chip") };
    // --plane-style: crisp = solid edges and nodes, no additive glow (glow washes out on light pages)
    colors.crisp = css("--plane-style") === "crisp";
    // Optional per-theme agent look: a fixed fill behind the logo, and the domain ring width in px
    colors.agentFill = css("--agent-fill");
    colors.agentRing = parseFloat(css("--agent-ring")) || 1.5;
    for (const k of Object.keys(EDGE_COLOR)) colors["edge_" + k] = css(EDGE_COLOR[k]);
    for (const k of Object.keys(STATE_COLOR)) colors["state_" + k] = css(STATE_COLOR[k]);
    colors.jev = css("--jev") || "#22d3ee";
    colors.jevAmber = css("--jev-amber") || "#f59e0b";
    colors.jevRed = css("--jev-red") || "#f87171";
  }

  function nodeColor(n) {
    if (n.kind === "agent" || n.kind === "subagent") {
      return colors["state_" + (n.state || (n.kind === "subagent" ? "idle" : "other"))] || colors.state_other;
    }
    return own({ web: colors.accent, doc: colors.ink, area: colors.accent, tool: colors.muted, msg: colors.edge_message,
             skill: colors.accent }, n.kind) || colors.muted;
  }

  function localPoint(e) {
    const r = canvas.getBoundingClientRect();
    return { sx: e.clientX - r.left, sy: e.clientY - r.top };
  }

  function hash01(value) {
    let h = 2166136261;
    for (const ch of String(value)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    return (h >>> 0) / 4294967295;
  }

  function jitter3(value, radius) {
    const a = hash01(value + ":a") * Math.PI * 2;
    const z = hash01(value + ":z") * 2 - 1;
    const r = Math.sqrt(Math.max(0, 1 - z * z)) * radius;
    return [Math.cos(a) * r, Math.sin(a) * r, z * radius];
  }

  function domainOf(node) {
    if (F) return F.canonicalDomain(node.domain || node.provider || "other");
    const raw = String(node.domain || node.provider || "other").toLowerCase();
    return own({ "claude-code": "claude", claude_code: "claude", "claude code": "claude", anthropic: "claude",
      "codex-cli": "codex", codex_cli: "codex", openai: "codex", gpt: "codex",   // one "GPT" runtime
      "antigravity-cli": "antigravity", agy: "antigravity", dsh: "deepseek" }, raw) || raw;
  }

  function domainLabel(domain) {
    const info = F && F.servedRuntime(domain);   // the server's label for a runtime it reads
    if (info) return info.label.toUpperCase();
    return own({ claude: "CLAUDE", claude_code: "CLAUDE", "claude-code": "CLAUDE",
      codex: "GPT", openai: "GPT", gpt: "GPT", pi: "PI", antigravity: "GOOGLE", deepseek: "DEEPSEEK",
      cloud: "CLOUD" }, domain) || String(domain).replace(/[-_]/g, " ").toUpperCase();
  }

  const hashedColors = new Map();   // runtime -> colour hashed from its id, for runtimes with no colour of their own
  function domainColor(domain) {
    const info = F && F.servedRuntime(domain);
    if (info && info.color && info.id === domain) return info.color;   // the server's colour for its runtime
    if (own(DOMAIN_COLORS, domain)) return own(DOMAIN_COLORS, domain);   // built in, and the older spellings
    if (info && info.color) return info.color;                         // another spelling of a served runtime
    if (!F) return colors.accent || "#8ba8ff";
    if (!hashedColors.has(domain)) hashedColors.set(domain, F.hashColor(domain));
    return hashedColors.get(domain);
  }

  function agentBrand(n) {
    const model = String(n.model || "").toLowerCase();
    const domain = domainOf(n), provider = String(n.provider || "").toLowerCase();
    // A runtime the server reads but this page has no logo for: a plain glyph, whatever its model.
    if (F && F.extraRuntime(domain)) return "runtime:" + domain;
    // A Codex runtime keeps its Codex mark even when its model is from the GPT family.
    if (domain === "codex" || provider.includes("codex")) return "codex";
    if (/gemini|argon|google/.test(model) || ["google", "antigravity"].includes(domain) || provider === "google") return "google";
    if (/claude|anthropic/.test(model) || domain === "claude" || provider === "anthropic") return "claude";
    if (/gpt|openai/.test(model) || domain === "openai" || domain === "gpt") return "openai";
    if (/deepseek/.test(model) || domain === "deepseek") return "deepseek";
    if (domain === "pi" || provider === "pi" || model === "pi") return "pi";
    return domain !== "other" ? domain : provider || "agent";
  }

  function drawAgentLogo(target, x, y, size, brand, onNode = false) {
    if (!target || !size) return;
    target.save();
    target.translate(x, y);
    const white = onNode ? "#fff" : colors.ink || "#333";
    if ((brand === "codex" || brand === "openai") && openaiMarkPath) {
      target.translate(-size / 2, -size / 2);
      target.scale(size / 24, size / 24);
      target.fillStyle = brand === "codex" && !onNode ? "#10a37f" : white;
      target.fill(openaiMarkPath);
    } else if (brand === "google" && googleMarkPath) {
      target.translate(-size / 2, -size / 2);
      target.scale(size / 24, size / 24);
      target.save();
      target.clip(googleMarkPath);
      target.fillStyle = "#4285f4"; target.fillRect(12, 12, 12, 12);
      target.fillStyle = "#ea4335"; target.fillRect(12, 0, 12, 12);
      target.fillStyle = "#fbbc05"; target.fillRect(0, 12, 12, 12);
      target.fillStyle = "#34a853"; target.fillRect(0, 0, 12, 12);
      target.restore();
    } else if (brand === "claude") {
      // Claude's warm sunburst mark stays clear at the small sizes used by the map.
      const radius = size * 0.48;
      target.beginPath();
      for (let i = 0; i < 16; i++) {
        const a = -Math.PI / 2 + i * Math.PI / 8;
        const r = i % 2 ? radius * 0.48 : radius;
        const px = Math.cos(a) * r, py = Math.sin(a) * r;
        if (!i) target.moveTo(px, py); else target.lineTo(px, py);
      }
      target.closePath();
      target.fillStyle = onNode ? "#fff" : "#d97757";
      target.fill();
    } else if (String(brand).startsWith("runtime:")) {
      // A runtime with no logo here: a square frame around its name's initial.
      const id = String(brand).slice("runtime:".length), side = size * 0.84;
      const name = F ? F.runtimeName(id) : id;
      target.strokeStyle = white;
      target.lineWidth = Math.max(1, size * 0.09);
      target.lineJoin = "miter";
      target.strokeRect(-side / 2, -side / 2, side, side);
      target.fillStyle = white;
      target.font = `700 ${Math.max(7, size * 0.5)}px system-ui, sans-serif`;
      target.textAlign = "center"; target.textBaseline = "middle";
      target.fillText(name.replace(/[^a-z0-9]/gi, "").slice(0, 1).toUpperCase() || "?", 0, 0.5);
    } else if (brand === "pi") {
      target.fillStyle = white;
      target.font = `700 ${Math.max(8, size * 0.83)}px Georgia, serif`;
      target.textAlign = "center"; target.textBaseline = "middle";
      target.fillText("π", 0, 0.5);
    } else {
      const label = String(brand || "?").replace(/[^a-z0-9]/gi, "").slice(0, 1).toUpperCase() || "?";
      target.fillStyle = white;
      target.font = `700 ${Math.max(8, size * 0.72)}px system-ui, sans-serif`;
      target.textAlign = "center"; target.textBaseline = "middle";
      target.fillText(label, 0, 0.5);
    }
    target.restore();
  }

  function normalize3(v) {
    const d = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / d, v[1] / d, v[2] / d];
  }

  function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross3(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
  function surfaceRadius() { return sceneRadius * 0.94; }
  function agentShellRadius() { return surfaceRadius() * AGENT_SHELL; }

  function loadFolded() {
    try { return JSON.parse(localStorage.getItem(FOLD_KEY) || "[]"); } catch { return []; }
  }
  function saveFolded() {
    try { localStorage.setItem(FOLD_KEY, JSON.stringify([...folded])); } catch { /* storage blocked */ }
  }

  function loadView() {
    if (!F) return null;
    try { return F.parseView(localStorage.getItem(VIEW_KEY)); } catch { return F.defaultView(); }
  }
  function saveView() {
    if (!F) return;
    try { localStorage.setItem(VIEW_KEY, F.serializeView(viewState)); } catch { /* storage blocked */ }
  }
  function isCube() { return !!(F && viewState && viewState.layout === "cube"); }
  // On the plane: not leaving, and not hidden by the filter bar.
  function onPlane(n) { return !!n && !n.gone && !n.filtered; }

  // Markdown is its own stratum: skills, and any file whose name ends in .md.
  function isMarkdown(n) {
    return n.kind === "skill" || (n.kind === "doc" && /\.md$/i.test(String(n.label || "")));
  }

  function resourceClusterKey(node) {
    const group = String(node.group || "").toLowerCase();
    if (node.kind === "doc") return `files:${group || String(node.label || node.id).toLowerCase()}`;
    if (node.kind === "tool") {
      if (group.startsWith("tool:")) return group;
      const id = String(node.id || "").toLowerCase();
      if (id.startsWith("shared:tool:")) return `tool:${id.slice("shared:tool:".length)}`;
      return `tools:${group || String(node.groupLabel || node.label || node.id).toLowerCase()}`;
    }
    return `${node.kind}:${group || String(node.groupLabel || node.label || node.id).toLowerCase()}`;
  }

  function sphericalPatchPoint(direction, angle, distance) {
    if (distance <= 0) return direction;
    const axis = Math.abs(direction[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
    const u = normalize3(cross3(direction, axis)), v = cross3(direction, u);
    const tangent = u.map((value, i) => value * Math.cos(angle) + v[i] * Math.sin(angle));
    return normalize3(direction.map((value, i) => value * Math.cos(distance) + tangent[i] * Math.sin(distance)));
  }

  function makeDomainSites(domains) {
    const fixed = {
      claude: [-0.94, -0.26, -0.22],
      pi: [0.92, 0.28, -0.18],
      codex: [-0.02, 0.08, 1],
      openai: [0.06, -0.94, 0.45],
      gpt: [0.06, -0.94, 0.45],
      antigravity: [0.1, 0.92, -0.42],
      deepseek: [0.55, -0.6, -0.6],
    };
    const sorted = [...new Set(domains)].sort();
    const sites = new Map();
    // A runtime with no fixed spot takes the free direction farthest from the five fixed ones and from each other.
    const taken = ["claude", "codex", "pi", "antigravity", "deepseek"].map(d => fixed[d]);
    sorted.forEach((domain, i) => {
      let v = own(fixed, domain);
      if (!v && F && F.freeDirection) {
        v = F.freeDirection(taken);
        taken.push(v);
      } else if (!v) {
        const golden = Math.PI * (3 - Math.sqrt(5));
        const y = 1 - 2 * (i + 0.5) / Math.max(1, sorted.length);
        const r = Math.sqrt(1 - y * y);
        const theta = i * golden + hash01(domain) * 0.18;
        v = [Math.cos(theta) * r, y, Math.sin(theta) * r];
      }
      const p = normalize3(v).map(x => x * agentShellRadius());
      sites.set(domain, p);
    });
    if (sorted.length === 1) sites.set(sorted[0], [0, 0, 0]);
    return sites;
  }

  function cameraPoint(point) {
    const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw);
    const cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);
    const target = cameraTargetId && nodes.get(cameraTargetId);
    const origin = target && !target.gone ? [target.dx, target.dy, target.dz] : [0, 0, 0];
    const rx = point[0] - origin[0], ry = point[1] - origin[1], rz = point[2] - origin[2];
    const x = rx * cy + rz * sy;
    const z1 = -rx * sy + rz * cy;
    const y = ry * cp - z1 * sp;
    const z = ry * sp + z1 * cp;
    const focal = sceneRadius * 4.4;
    const scale = focal / Math.max(focal * 0.45, focal - z);
    return { x: width / 2 + view.x + x * scale * view.k, y: height / 2 + view.y + y * scale * view.k, depth: z, scale };
  }

  function weightedDomainPoint(node) {
    const weights = node.domainWeights || {};
    const entries = Object.entries(weights).filter(([domain, weight]) => domainSites.has(domain) && Number(weight) > 0);
    if (!entries.length) {
      const domains = node.domains || [];
      const picked = domains.filter(domain => domainSites.has(domain));
      if (!picked.length) return [0, 0, 0];
      return picked.reduce((sum, domain) => sum.map((v, i) => v + domainSites.get(domain)[i] / picked.length), [0,0,0]);
    }
    const total = entries.reduce((sum, [, weight]) => sum + Number(weight), 0);
    return entries.reduce((sum, [domain, weight]) => sum.map((v, i) => v + domainSites.get(domain)[i] * Number(weight) / total), [0,0,0]);
  }

  // A runtime's agents in spiral order: each subagent right after its parent, so it lands near it.
  function orderWithChildren(list, ids, byId) {
    const children = new Map();
    for (const n of list) if (n.kind === "subagent" && ids.has(n.parent)) {
      if (!children.has(n.parent)) children.set(n.parent, []);
      children.get(n.parent).push(n);
    }
    const ordered = [], seen = new Set();
    const visit = n => {
      if (seen.has(n.id)) return;
      seen.add(n.id); ordered.push(n);
      for (const child of (children.get(n.id) || []).sort(byId)) visit(child);
    };
    list.filter(n => !(n.kind === "subagent" && ids.has(n.parent))).sort(byId).forEach(visit);
    list.sort(byId).forEach(visit);   // anything left (a parent loop) still gets a spot
    return ordered;
  }

  function layoutScene() {
    const hasMarkdown = [...nodes.values()].some(n => onPlane(n) && isMarkdown(n));
    const cube = isCube();
    // leave room for the .md shell when there is one, and for the cube corners nearest the camera
    sceneRadius = Math.max(130, Math.min(width, height) * 0.46 / (hasMarkdown ? 1.32 : 1) / (cube ? 1.2 : 1));
    const agents = [...nodes.values()].filter(n => onPlane(n) && isAgent(n));
    const domains = agents.map(domainOf);
    domainSites = makeDomainSites(domains);
    domainMeta = new Map();
    for (const n of agents) {
      const domain = domainOf(n), meta = domainMeta.get(domain) || { count: 0, cloud: false };
      meta.count += 1;
      meta.cloud = meta.cloud || n.environment === "cloud";
      domainMeta.set(domain, meta);
    }
    const depthOf = node => {
      let depth = 0, parent = node.parent, seen = new Set();
      while (parent && nodes.has(parent) && !seen.has(parent)) {
        seen.add(parent); depth++; parent = nodes.get(parent).parent;
      }
      return depth;
    };
    const goldenAngle = Math.PI * (3 - Math.sqrt(5));
    // Each runtime gets a small sphere of its own, sitting just on its side of the dividing plane(s)
    // between runtimes (in the middle when there is only one). Its agents spread evenly over that
    // sphere's surface about one node apart, so the sphere grows with its agent count. Subagents come
    // right after their parent in the spiral order, so they land near it.
    const spacing = 2.6 * KIND_RADIUS.agent;   // px between neighbouring agents
    agentSpacingPx = spacing * 0.9;
    const byId = (a, b) => String(a.id).localeCompare(String(b.id));
    const domainDir = domain => {
      const site = domainSites.get(domain) || [0, 0, 0];
      return Math.hypot(...site) > 1e-6 ? normalize3(site) : [0, 0, 1];
    };
    const byDomain = new Map();
    for (const n of agents) {
      const list = byDomain.get(domainOf(n)) || [];
      list.push(n);
      byDomain.set(domainOf(n), list);
    }
    domainBalls = new Map();
    // Cube layout: three nested cubes. Their corners reach about as far as the spheres did, and the inner one
    // grows when there are many agents, up to most of the resource cube.
    const midHalf = surfaceRadius() * CUBE_SCALE;
    cubeHalves = {
      inner: Math.min(midHalf * 0.8, Math.max(agentShellRadius() * CUBE_SCALE, spacing * Math.sqrt(agents.length / 3))),
      mid: midHalf,
      outer: midHalf * MD_SHELL,
    };
    for (const [domain, list] of byDomain) {
      const radius = Math.max(spacing * 0.8, spacing * Math.sqrt(list.length / (4 * Math.PI)));
      if (cube) {
        // Each runtime keeps its own region: a patch of the inner cube around its direction, agents about one
        // spacing apart (a sunflower spiral), subagents next to their parent as on the spheres.
        const half = cubeHalves.inner, dir = domainDir(domain), stepAngle = spacing / half / 1.7;
        const ids = new Set(list.map(n => n.id)), ordered = orderWithChildren(list, ids, byId);
        ordered.forEach((n, i) => {
          n.anchorDir = sphericalPatchPoint(dir, i * goldenAngle, Math.min(1.25, stepAngle * Math.sqrt(i + 0.5)));
          n.ball = domain;
          [n.ax, n.ay, n.az] = F.cubePoint(n.anchorDir, half);
        });
        continue;
      }
      // step back from each dividing plane: the sum of the planes' normals, pointing to our side
      const dir = domainDir(domain);
      let away = [0, 0, 0];
      for (const other of byDomain.keys()) if (other !== domain) {
        const normal = normalize3(dir.map((value, i) => value - domainDir(other)[i]));
        away = away.map((value, i) => value + normal[i]);
      }
      const center = Math.hypot(...away) > 1e-6 ? normalize3(away).map(value => value * (radius + spacing * 0.6)) : [0, 0, 0];
      domainBalls.set(domain, { center, radius });
      const ordered = orderWithChildren(list, new Set(list.map(n => n.id)), byId);
      ordered.forEach((n, i) => {
        const y = 1 - 2 * (i + 0.5) / ordered.length, r = Math.sqrt(Math.max(0, 1 - y * y)), t = i * goldenAngle;
        n.anchorDir = [Math.cos(t) * r, y, Math.sin(t) * r];
        n.ball = domain;
        [n.ax, n.ay, n.az] = n.anchorDir.map((value, k) => center[k] + value * radius);
      });
    }
    const resourceClusters = new Map();
    // Skills spread evenly over the .md shell (a Fibonacci sphere in id order).
    const skills = [...nodes.values()].filter(n => n.kind === "skill" && onPlane(n))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    // On a cube a point keeps its direction and moves out to the cube's surface (filters.js cubePoint).
    const onStratum = (dir, sphereRadius, cubeHalf) => cube ? F.cubePoint(dir, cubeHalf) : dir.map(value => value * sphereRadius);
    skills.forEach((n, i) => {
      const y = 1 - 2 * (i + 0.5) / skills.length, r = Math.sqrt(Math.max(0, 1 - y * y)), t = i * goldenAngle;
      [n.ax, n.ay, n.az] = onStratum([Math.cos(t) * r, y, Math.sin(t) * r], surfaceRadius() * MD_SHELL, cubeHalves.outer);
      Object.assign(n, { surfaceCluster: null, surfaceClusterSize: skills.length, foldHidden: false, foldCount: 0 });
    });
    for (const n of nodes.values()) {
      if (isAgent(n) || !onPlane(n) || n.kind === "skill") continue;
      const key = resourceClusterKey(n);
      let cluster = resourceClusters.get(key);
      if (!cluster) resourceClusters.set(key, cluster = { key, members: [], weights: {} });
      cluster.members.push(n);
      for (const [domain, weight] of Object.entries(n.domainWeights || {})) {
        if (domainSites.has(domain) && Number(weight) > 0) cluster.weights[domain] = (cluster.weights[domain] || 0) + Number(weight);
      }
      if (!Object.keys(n.domainWeights || {}).length) {
        for (const domain of n.domains || []) if (domainSites.has(domain)) cluster.weights[domain] = (cluster.weights[domain] || 0) + 1;
      }
    }
    const clustersByAffinity = new Map();
    for (const cluster of resourceClusters.values()) {
      cluster.members.sort((a, b) => String(a.id).localeCompare(String(b.id)));
      cluster.domains = Object.keys(cluster.weights).sort();
      cluster.affinity = cluster.domains.join("|") || "unassigned";
      const base = weightedDomainPoint({ domainWeights: cluster.weights, domains: cluster.domains });
      cluster.direction = Math.hypot(...base) > 1e-4 ? normalize3(base) : normalize3(jitter3(`runtime:${cluster.affinity}`, 1));
      const peers = clustersByAffinity.get(cluster.affinity) || [];
      peers.push(cluster);
      clustersByAffinity.set(cluster.affinity, peers);
    }
    // A cube face sits nearer the centre than the sphere did, so the same angle is a shorter step on it: spread more.
    const spread = cube ? 1.45 : 1;
    for (const [affinity, clusters] of clustersByAffinity) {
      clusters.sort((a, b) => a.key.localeCompare(b.key));
      const cap = clusters.length < 2 ? 0 : spread * Math.min(0.74, 0.12 + 0.11 * Math.sqrt(clusters.length));
      clusters.forEach((cluster, clusterIndex) => {
        const clusterAngle = clusterIndex * goldenAngle + hash01(affinity) * Math.PI * 2;
        const clusterDistance = cap * Math.sqrt((clusterIndex + 0.5) / clusters.length);
        cluster.direction = sphericalPatchPoint(cluster.direction, clusterAngle, clusterDistance);
        const memberCount = cluster.members.length;
        const fold = memberCount > 1 && folded.has(cluster.key);
        const memberSpread = memberCount < 2 || fold ? 0 : spread * Math.min(0.24, 0.045 * Math.sqrt(memberCount));
        cluster.members.forEach((n, memberIndex) => {
          const angle = memberIndex * goldenAngle + hash01(cluster.key) * Math.PI * 2;
          const distance = memberSpread * Math.sqrt((memberIndex + 0.5) / memberCount);
          const point = sphericalPatchPoint(cluster.direction, angle, distance);
          // a .md keeps its place in its folder's patch, one stratum further out
          const md = isMarkdown(n);
          [n.ax, n.ay, n.az] = onStratum(point, surfaceRadius() * (md ? MD_SHELL : 1), md ? cubeHalves.outer : cubeHalves.mid);
          n.surfaceCluster = cluster.key;
          n.surfaceClusterSize = memberCount;
          n.foldHidden = fold && memberIndex > 0;   // a folded cluster shows only its first member
          n.foldCount = fold && memberIndex === 0 ? memberCount : 0;
        });
      });
    }
  }

  async function poll() {
    if (!active) return;
    try {
      const res = await fetch("/api/graph", { cache: "no-store" });
      if (res.ok) applyGraph(await res.json());
    } catch (err) {
      /* server down: keep drawing the last plane */
    }
  }

  // Agents without an open session move to the folded "Closed" window. Keep recent Pi children
  // on the plane briefly so a quick subagent run remains visible after the parent tool returns.
  function splitClosed(data) {
    const now = Date.now() / 1000;
    const recentPiSubagents = new Set(data.nodes.filter(n => n.kind === "subagent" && n.provider === "pi" &&
      n.open === false && n.mtime && now - n.mtime <= RECENT_PI_SUBAGENT_SECONDS).map(n => n.id));
    const closed = data.nodes.filter(n => (n.kind === "agent" || n.kind === "subagent") && n.open === false &&
      !recentPiSubagents.has(n.id));
    if (!closed.length) return { nodes: data.nodes, edges: data.edges, closed };
    const gone = new Set(closed.map(n => n.id));
    const kept = data.edges.filter(e => !gone.has(e.src) && !gone.has(e.dst));
    const used = new Set();
    for (const e of kept) { used.add(e.src); used.add(e.dst); }
    const live = data.nodes.filter(n => n.kind === "agent" || n.kind === "subagent" ? !gone.has(n.id) : used.has(n.id));
    return { nodes: live, edges: kept, closed };
  }

  function placeResourcesByUsage(data) {
    const byId = new Map(data.nodes.map(n => [n.id, n])), usage = new Map();
    for (const node of data.nodes) if (!isAgent(node)) {
      node.domainWeights = {}; node.domains = []; node.cloudDomains = []; node.cloud = false;
    }
    for (const edge of data.edges) {
      const src = byId.get(edge.src), dst = byId.get(edge.dst);
      if (!src || !dst || !isAgent(src) || isAgent(dst)) continue;
      const domain = domainOf(src), record = usage.get(dst.id) || { weights: Object.create(null), cloud: new Set() };
      record.weights[domain] = (record.weights[domain] || 0) + (edge.count || 1);
      if (src.environment === "cloud") record.cloud.add(domain);
      usage.set(dst.id, record);
    }
    for (const node of data.nodes) {
      const record = usage.get(node.id);
      if (!record) continue;
      node.domainWeights = record.weights;
      node.domains = Object.keys(record.weights).sort();
      node.space = node.domains.length > 1 ? "shared" : node.domains[0];
      node.cloudDomains = [...record.cloud].sort();
      node.cloud = record.cloud.size > 0;
    }
  }

  function renderClosed(closed) {
    if (!closedPanel) return;
    closedPanel.win.hidden = !closed.length;
    closedPanel.title.textContent = `Closed · ${closed.length}`;
    const list = [...closed].sort((a, b) => (b.mtime || 0) - (a.mtime || 0));
    const chips = list.map(n => {
      const chip = el("button", "closed-chip");
      chip.type = "button";
      const logo = document.createElement("canvas");
      logo.width = logo.height = 40;
      logo.className = "closed-brand-logo";
      logo.setAttribute("aria-hidden", "true");
      drawAgentLogo(logo.getContext("2d"), 20, 20, 27, agentBrand(n));
      const dot = el("span", "closed-dot");
      dot.style.background = nodeColor({ kind: n.kind, state: n.state });
      chip.append(logo, dot, el("span", "closed-name", n.name || n.label || n.id));
      chip.title = [n.name || n.label, n.role, n.model, n.state, n.kind].filter(Boolean).join(" · ");
      chip.setAttribute("aria-label", chip.title);
      if (n.jobId) chip.addEventListener("click", () => onOpen(n.jobId));
      else chip.disabled = true;
      return chip;
    });
    const grid = el("div", "closed-grid");
    grid.append(...chips);
    closedPanel.body.replaceChildren(grid);
  }

  function applyGraph(raw) {
    if (F && F.useRuntimes) F.useRuntimes(raw.runtimes);   // labels, colours, aliases, order; absent: built-in tables
    const data = splitClosed(raw);
    placeResourcesByUsage(data);
    renderClosed(data.closed);
    onStats(data.nodes.filter(n => isAgent(n) && n.open !== false));
    const seen = new Set();
    for (const n of data.nodes) {
      seen.add(n.id);
      let node = nodes.get(n.id);
      if (!node) {
        node = { id: n.id, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
                 dx: 0, dy: 0, dz: 0, born: performance.now(), gone: 0, ax: 0, ay: 0, az: 0 };
        nodes.set(n.id, node);
      }
      Object.assign(node, { kind: n.kind, label: n.label, name: n.name || n.label, state: n.state, jobId: n.jobId, gone: 0,
        group: n.group || n.kind, groupLabel: n.groupLabel || n.group || n.kind, role: n.role, model: n.model,
        provider: n.provider || "claude", domain: n.domain || n.provider || "claude", space: n.space || n.domain || n.provider || "claude",
        environment: n.environment || "local", cloud: !!n.cloud || n.environment === "cloud",
        cloudDomains: n.cloudDomains || [], domains: n.domains || [], domainWeights: n.domainWeights || {}, parent: n.parent,
        tier: typeof n.tier === "number" ? n.tier : null });
    }
    for (const [id, node] of nodes) {
      if (!seen.has(id) && !node.gone) node.gone = performance.now();
    }
    const keep = new Set();
    for (const e of data.edges) {
      const key = e.src + "|" + e.dst + "|" + e.kind;
      keep.add(key);
      const cur = edges.get(key) || { key, src: e.src, dst: e.dst, kind: e.kind, intensity: 0 };
      Object.assign(cur, { count: e.count, active: e.active, pulse: e.pulse, lastAt: e.lastAt });
      edges.set(key, cur);
    }
    for (const key of [...edges.keys()]) if (!keep.has(key)) edges.delete(key);
    if (Number.isFinite(raw.generatedAt)) serverNow = raw.generatedAt;
    if (Number.isFinite(raw.activeWindow) && raw.activeWindow > 0) activeWindow = raw.activeWindow;
    applyFilter();   // which nodes the filter bar shows, then the layout over just those
    simAlpha = Math.max(simAlpha, 0.6);  // new data reheats the layout a little
    agentNames = new Map(raw.nodes.filter(isAgent).map(n => [n.id, n.name || n.label || n.id]));
    // A server that has not read its transcripts yet sends no generatedAt; wait for it before priming.
    if (raw.generatedAt) {
      takeShips(Array.isArray(raw.ships) ? raw.ships : [], raw.generatedAt);
      takeJevs(Array.isArray(raw.jevs) ? raw.jevs : [], raw.generatedAt);
    }
  }

  // ---- Filter bar: which nodes are on the plane (filters.js decides), then a fresh layout over just those, so the
  // nodes left spread out instead of leaving holes. A node coming back fades in at its new spot.
  function applyFilter() {
    const list = [...nodes.values()].filter(n => !n.gone);
    const out = F ? F.filterGraph(list, [...edges.values()], viewState,
      { now: serverNow, activeWindow, keep: jevKeep ? [JEV_NODE] : [] }) : null;
    const now = performance.now();
    for (const n of list) {
      const hidden = !!out && !out.shown.has(n.id);
      if (hidden) n.filtered = true;
      else if (n.filtered) { n.filtered = false; n.placed = false; n.born = now; }
      n.recent = !!out && out.recent.has(n.id);
    }
    filterCount = { count: list.filter(n => !n.filtered).length, total: list.length };
    dropFilteredSelection();
    layoutScene();
    for (const n of nodes.values()) if (!n.placed && onPlane(n)) {
      n.x = n.dx = n.ax; n.y = n.dy = n.ay; n.z = n.dz = n.az; n.vx = n.vy = n.vz = 0; n.placed = true;
    }
    renderFilterBar();
  }

  // A hidden node cannot stay hovered, selected, or the camera's centre.
  function dropFilteredSelection() {
    const hidden = id => { const n = nodes.get(id); return !!n && !!n.filtered; };
    if (hover && hover.filtered) hover = null;
    if (cameraTargetId && hidden(cameraTargetId)) cameraTargetId = null;
    if (!panel) return;
    const edge = selectedKey && edges.get(selectedKey);
    if ((selectedAgent && hidden(selectedAgent)) || (edge && (hidden(edge.src) || hidden(edge.dst)))) { closeFlow(); return; }
    let dropped = false;
    for (const id of [...selectedItems.keys()]) if (hidden(id)) { selectedItems.delete(id); dropped = true; }
    if (dropped) { if (selectedItems.size) renderSelectionPanel(); else closeFlow(); }
    syncCenterButton();
  }

  // The Jev node stays on the plane in Tools & files "None" (or "Active") while a cue from a shown agent is showing.
  function jevCueShowing(now) {
    if (!J || !jevState || !jevState.cues.length) return false;
    return jevState.cues.some(c => onPlane(nodes.get(c.source)) && J.frameAt(c, now, REDUCED).stage !== "gone");
  }

  function syncJevKeep(now) {
    const keep = jevCueShowing(now);
    if (keep === jevKeep) return;
    jevKeep = keep;
    applyFilter();
  }

  function setView(change) {
    if (!F) return;
    const before = viewState.layout;
    viewState = F.normalizeView({ ...viewState, ...change });
    saveView();
    applyFilter();
    simAlpha = Math.max(simAlpha, 0.6);
    if (viewState.layout !== before && REDUCED) {   // reduced motion: jump to the new layout, no travel
      for (const n of nodes.values()) if (onPlane(n)) { n.x = n.dx = n.ax; n.y = n.dy = n.ay; n.z = n.dz = n.az; }
    }
  }

  // Runtime chips and the Model menu are rebuilt only when what they list changes, so focus stays put.
  let filterBarKey = "";
  function renderFilterBar() {
    if (!filterBar || !F) return;
    const agents = [...nodes.values()].filter(n => !n.gone && isAgent(n));
    const runtimes = F.runtimesPresent(agents);
    const key = JSON.stringify([runtimes.map(r => [r.domain, r.name, r.count, r.models.map(m => [m.key, m.count])]), viewState]);
    filterBar.count.textContent = `showing ${filterCount.count} of ${filterCount.total}`;
    filterBar.count.title = `${agents.filter(n => !n.filtered).length} of ${agents.length} agents shown`;
    filterBar.reset.disabled = F.isDefaultView(viewState);
    for (const b of filterBar.resourceButtons) b.setAttribute("aria-pressed", String(b.dataset.pfResources === viewState.resources));
    if (filterBar.activeButton) {
      filterBar.activeButton.title = `Only tools and files in use now or in the last ${Math.max(1, Math.round(activeWindow / 60))} min`;
    }
    for (const b of filterBar.layoutButtons) b.setAttribute("aria-pressed", String(b.dataset.pfLayout === viewState.layout));
    if (key === filterBarKey) return;
    filterBarKey = key;
    const active = document.activeElement;
    const focused = active && filterBar.root.contains(active) ? (active.dataset.pfDomain || active.dataset.pfModel || null) : null;
    const chips = runtimes.map(r => {
      const shown = !viewState.hiddenRuntimes.includes(r.domain);
      const chip = el("button", "pf-chip");
      chip.type = "button";
      chip.dataset.pfDomain = r.domain;
      chip.setAttribute("aria-pressed", String(shown));
      chip.title = `${shown ? "Hide" : "Show"} ${r.name} agents`;
      const swatch = el("span", "pf-swatch");
      swatch.style.setProperty("--pf-color", domainColor(r.domain));
      chip.append(swatch, el("span", "", r.name), el("span", "pf-n", String(r.count)));
      return chip;
    });
    filterBar.runtimes.replaceChildren(...(chips.length ? chips : [el("span", "pf-empty", "no agents")]));
    const hiddenModels = runtimes.reduce((sum, r) => sum + r.models.filter(m => viewState.hiddenModels.includes(m.key)).length, 0);
    filterBar.modelsSummary.textContent = hiddenModels ? `Model · ${hiddenModels} hidden` : "Model";
    const groups = runtimes.map(r => {
      const off = viewState.hiddenRuntimes.includes(r.domain);
      const set = el("fieldset", "pf-model-group");
      set.disabled = off;
      set.append(el("legend", "", off ? `${r.name} (hidden)` : r.name));
      for (const m of r.models) {
        const label = el("label", "pf-model");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.dataset.pfModel = m.key;
        box.checked = !viewState.hiddenModels.includes(m.key);
        label.append(box, el("span", "pf-model-name", m.model || "unknown model"), el("span", "pf-n", String(m.count)));
        set.append(label);
      }
      return set;
    });
    const all = button("Show all models", () => setView({ hiddenModels: [] }));
    all.className = "pf-all";
    all.disabled = !viewState.hiddenModels.length;
    filterBar.modelMenu.replaceChildren(...(groups.length ? groups : [el("div", "pf-empty", "no agents")]), all);
    if (focused) {
      const again = [...filterBar.root.querySelectorAll("[data-pf-domain], [data-pf-model]")]
        .find(node => node.dataset.pfDomain === focused || node.dataset.pfModel === focused);
      if (again) again.focus();
    }
  }

  function initFilterBar() {
    const root = document.getElementById("plane-filters");
    if (!root) return;
    if (!F) { root.hidden = true; return; }
    filterBar = {
      root,
      runtimes: root.querySelector("#pf-runtimes"),
      models: root.querySelector("#pf-models"),
      modelsSummary: root.querySelector("#pf-models summary"),
      modelMenu: root.querySelector("#pf-model-menu"),
      resourceButtons: [...root.querySelectorAll("[data-pf-resources]")],
      activeButton: root.querySelector('[data-pf-resources="active"]'),
      layoutButtons: [...root.querySelectorAll("[data-pf-layout]")],
      count: root.querySelector("#pf-count"),
      reset: root.querySelector("#pf-reset"),
    };
    filterBar.runtimes.addEventListener("click", e => {
      const chip = e.target.closest("[data-pf-domain]");
      if (!chip) return;
      const domain = chip.dataset.pfDomain, hidden = viewState.hiddenRuntimes;
      setView({ hiddenRuntimes: hidden.includes(domain) ? hidden.filter(d => d !== domain) : [...hidden, domain] });
    });
    filterBar.modelMenu.addEventListener("change", e => {
      const box = e.target.closest("[data-pf-model]");
      if (!box) return;
      const key = box.dataset.pfModel, rest = viewState.hiddenModels.filter(k => k !== key);
      setView({ hiddenModels: box.checked ? rest : [...rest, key] });
    });
    for (const b of filterBar.resourceButtons) b.addEventListener("click", () => setView({ resources: b.dataset.pfResources }));
    for (const b of filterBar.layoutButtons) b.addEventListener("click", () => setView({ layout: b.dataset.pfLayout }));
    filterBar.reset.addEventListener("click", () => setView(F.defaultView()));
    // The Model menu closes on a click elsewhere, and on Escape (focus goes back to its button).
    document.addEventListener("click", e => {
      if (filterBar.models.open && !filterBar.models.contains(e.target)) filterBar.models.open = false;
    });
    filterBar.models.addEventListener("keydown", e => {
      if (e.key === "Escape" && filterBar.models.open) {
        e.stopPropagation();
        filterBar.models.open = false;
        filterBar.modelsSummary.focus();
      }
    });
    renderFilterBar();
  }

  // ---- Ship events: a successful push or PR sends a beam of light out of the agent and its repo folder.
  function takeShips(list, serverNow) {
    for (const ship of list) {
      if (!ship || shipsSeen.has(ship.id)) continue;
      shipsSeen.add(ship.id);
      if (shipsPrimed && ship.ok && (ship.step === "push" || ship.step === "pr") &&
          serverNow - (ship.at || 0) <= SHIP_FRESH_S) fireShip(ship);
    }
    shipsPrimed = true;
    // The server keeps the newest 200, so ids that have dropped off its list never come back.
    if (shipsSeen.size > 2000) shipsSeen = new Set(list.map(ship => ship.id));
    renderShips(list);
  }

  // The node a folder's beam leaves from: the first member of its group, the one a fold keeps on show.
  function folderNode(group) {
    const key = "files:" + String(group).toLowerCase();
    let first = null;
    for (const n of nodes.values()) {
      if (!onPlane(n) || n.surfaceCluster !== key) continue;
      if (!first || String(n.id).localeCompare(String(first.id)) < 0) first = n;
    }
    return first;
  }

  function fireShip(ship) {
    const born = performance.now();
    const reach = ship.step === "pr" ? 1.15 : 1, width = ship.step === "pr" ? 1.35 : 1;   // a PR is the bigger moment
    const agent = nodes.get(ship.agent);
    if (onPlane(agent) && isAgent(agent)) {
      beams.push({ id: agent.id, color: domainColor(domainOf(agent)), born, reach, width });
    }
    const folder = ship.target && folderNode(ship.target);
    if (folder) beams.push({ id: folder.id, color: colors.accent, born, reach, width });
  }

  // Beams go straight out from the surface their node sits on: an agent's runtime sphere, or the big
  // spheres around the origin for files. They are projected like everything else, so they turn with the scene.
  function drawBeams(now) {
    if (!beams.length) return;   // nothing in flight: no work and no allocations this frame
    const life = REDUCED ? BEAM_STILL_MS : BEAM_MS;
    ctx.save();
    ctx.globalCompositeOperation = colors.crisp ? "source-over" : "lighter";
    ctx.lineCap = "round";
    for (let i = beams.length - 1; i >= 0; i--) {
      const beam = beams[i], n = nodes.get(beam.id), t = (now - beam.born) / life;
      if (t >= 1 || !n || (n.gone && now - n.gone >= 900)) { beams.splice(i, 1); continue; }
      if (n.filtered) continue;   // hidden by the filter bar: no beam
      let ux, uy, uz;
      if (isCube()) {
        [ux, uy, uz] = F.cubeNormal([n.dx, n.dy, n.dz]);   // straight out of the cube face it sits on
      } else {
        const ball = isAgent(n) ? domainBalls.get(n.ball) : null;
        ux = n.dx - (ball ? ball.center[0] : 0); uy = n.dy - (ball ? ball.center[1] : 0); uz = n.dz - (ball ? ball.center[2] : 0);
        const d = Math.hypot(ux, uy, uz);
        if (d < 1e-6) { ux = 0; uy = -1; uz = 0; } else { ux /= d; uy /= d; uz /= d; }
      }
      // Reduced motion: no growth and no fade, the beam simply stands for a moment.
      const grow = REDUCED ? 1 : 1 - Math.pow(1 - Math.min(1, t / 0.3), 3);   // shoots out fast, then holds
      const fade = REDUCED ? 1 : 1 - t * t;
      const length = sceneRadius * 0.7 * beam.reach * grow;
      if (length < 1) continue;
      const a = cameraPoint([n.dx, n.dy, n.dz]);
      const b = cameraPoint([n.dx + ux * length, n.dy + uy * length, n.dz + uz * length]);
      const near = Math.max(0, Math.min(1, (a.depth / sceneRadius + 1) / 2));   // dimmer toward the back, like labels
      const leaving = n.gone ? Math.max(0, 1 - (now - n.gone) / 900) : 1;
      const alpha = fade * leaving * (0.45 + 0.55 * near);
      const light = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
      light.addColorStop(0, withAlpha(beam.color, alpha));
      light.addColorStop(0.75, withAlpha(beam.color, alpha * 0.7));
      light.addColorStop(1, withAlpha(beam.color, 0));
      ctx.strokeStyle = light;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      ctx.globalAlpha = 0.3;                                    // the wide soft halo
      ctx.lineWidth = 10 * beam.width * a.scale;
      ctx.stroke();
      ctx.globalAlpha = 1;                                      // the narrow bright core
      ctx.lineWidth = 2 * beam.width * a.scale;
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---- Jev calls: a packet runs from the agent to the Jev node and back along the straight line between their
  // projected positions (recomputed every frame, so it follows the rotating camera). jev.js decides the stages.
  function takeJevs(list, serverNow) {
    if (J) jevState = J.observeJev(jevState, list, serverNow, performance.now());
  }

  function drawJevNode(n, radius, ring, ringWidth) {
    const r = radius + 1, g = Math.max(2, r * 0.36), o = r + 3;
    ctx.lineCap = "butt"; ctx.lineJoin = "miter";
    ctx.fillStyle = colors.bg || "#000";
    ctx.fillRect(n.sx - r, n.sy - r, r * 2, r * 2);
    ctx.strokeStyle = ring || colors.jev;
    ctx.lineWidth = ringWidth;
    ctx.strokeRect(n.sx - r, n.sy - r, r * 2, r * 2);
    ctx.strokeStyle = colors.jev;   // the lens: a cross-hair with a small square at its centre
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(n.sx - o, n.sy); ctx.lineTo(n.sx - g, n.sy); ctx.moveTo(n.sx + g, n.sy); ctx.lineTo(n.sx + o, n.sy);
    ctx.moveTo(n.sx, n.sy - o); ctx.lineTo(n.sx, n.sy - g); ctx.moveTo(n.sx, n.sy + g); ctx.lineTo(n.sx, n.sy + o);
    ctx.stroke();
    ctx.fillStyle = colors.jev;
    ctx.fillRect(n.sx - g / 2, n.sy - g / 2, g, g);
  }

  // The outcome marker at the agent's top-right corner. Squares, diamonds and a cross, never rounded.
  function drawJevMarker(agent, outcome, alpha) {
    const r = agent.drawR || 8, s = 8, x = agent.sx + r + 4, y = agent.sy - r - 4;
    const diamond = () => {
      ctx.beginPath();
      ctx.moveTo(x, y - s * 0.7); ctx.lineTo(x + s * 0.7, y); ctx.lineTo(x, y + s * 0.7); ctx.lineTo(x - s * 0.7, y);
      ctx.closePath();
    };
    ctx.globalAlpha = alpha;
    ctx.lineWidth = 1.5;
    ctx.setLineDash(outcome === "unknown" ? [2, 2] : []);
    if (outcome === "applied") { ctx.fillStyle = colors.jev; ctx.fillRect(x - s / 2, y - s / 2, s, s); }
    else if (outcome === "partial") { ctx.strokeStyle = colors.jevAmber; diamond(); ctx.stroke(); }
    else if (outcome === "fallback") { ctx.fillStyle = colors.jevAmber; diamond(); ctx.fill(); }
    else if (outcome === "failed") {
      ctx.strokeStyle = colors.jevRed; ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x - s / 2, y - s / 2); ctx.lineTo(x + s / 2, y + s / 2); ctx.moveTo(x + s / 2, y - s / 2); ctx.lineTo(x - s / 2, y + s / 2);
      ctx.stroke();
    } else {   // answered and done: the text colour; missing and unknown: grey (unknown dashed)
      ctx.strokeStyle = outcome === "missing" || outcome === "unknown" ? colors.muted : colors.ink;
      ctx.strokeRect(x - s / 2, y - s / 2, s, s);
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  function drawJevCues(now) {
    if (!jevState || !jevState.cues.length) return;   // nothing showing: no work this frame
    const node = nodes.get(JEV_NODE);
    const lens = onPlane(node) && !node.foldHidden && Number.isFinite(node.sx) ? node : null;
    ctx.save();
    ctx.globalCompositeOperation = "source-over";
    ctx.lineCap = "butt"; ctx.lineJoin = "miter";
    for (const c of jevState.cues) {
      const agent = nodes.get(c.source);
      if (!onPlane(agent) || agent.foldHidden || !isAgent(agent) || !Number.isFinite(agent.sx)) continue;
      const f = J.frameAt(c, now, REDUCED);
      if (f.stage === "gone") continue;
      if (f.stage === "mark") { drawJevMarker(agent, f.outcome, REDUCED ? 1 : 1 - 0.6 * f.t); continue; }
      if (!lens) continue;
      const lr = (lens.drawR || 7) + 1;
      if (f.stage === "pending") {   // reduced motion: a still, dashed frame held around the Jev node
        ctx.strokeStyle = colors.jev; ctx.lineWidth = 1.5; ctx.setLineDash([3, 2]);
        ctx.strokeRect(lens.sx - lr - 4, lens.sy - lr - 4, (lr + 4) * 2, (lr + 4) * 2);
        ctx.setLineDash([]);
        continue;
      }
      const dx = lens.sx - agent.sx, dy = lens.sy - agent.sy, d = Math.hypot(dx, dy) || 1;
      ctx.strokeStyle = withAlpha(colors.jev, 0.55); ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(agent.sx, agent.sy); ctx.lineTo(lens.sx, lens.sy); ctx.stroke();
      const reach = Math.max(0, 1 - (lr + 4) / d);   // the packet rests at the lens's edge
      const t = (f.stage === "out" ? f.t : f.stage === "back" ? 1 - f.t : 1) * reach;
      ctx.fillStyle = colors.jev;
      ctx.fillRect(agent.sx + dx * t - 3, agent.sy + dy * t - 3, 6, 6);
      if (f.stage === "scan") {   // a line sweeps down the lens while Jev decides
        const y = lens.sy - lr + 2 * lr * f.t;
        ctx.fillStyle = withAlpha(colors.jev, 0.18);
        ctx.fillRect(lens.sx - lr, lens.sy - lr, lr * 2, y - (lens.sy - lr));
        ctx.strokeStyle = colors.jev; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.moveTo(lens.sx - lr - 3, y); ctx.lineTo(lens.sx + lr + 3, y); ctx.stroke();
      }
    }
    ctx.restore();
  }

  // The words for the cues showing (role=status), so the meaning never depends on the motion.
  function updateJevLine(now) {
    if (!jevState || !jevLineEl) return;
    jevState = J.pruneJev(jevState, now);
    const text = jevState.cues.length ? J.jevLine(jevState, now, id => {
      const n = nodes.get(id);
      return onPlane(n) && isAgent(n) ? truncate(n.name || n.label || id, 40) : null;
    }) : "";
    if (text === jevLineText) return;
    jevLineText = text;
    jevLineEl.textContent = text;
    jevLineEl.hidden = !text;
  }

  // Agents slide over the inner agent shell. Resources form surface clusters by folder or
  // tool family, arranged near the weighted center of the runtime spaces that use them.
  function step(now) {
    simAlpha = Math.max(0.02, simAlpha * 0.985);
    const cube = isCube();
    // on the cube an agent may wander about two spacings from its spot (the spheres use agentWander)
    const cubeWander = Math.min(agentWander, 2 * agentSpacingPx / Math.max(1, cubeHalves.inner));
    const agents = [];
    for (const [id, n] of nodes) {
      if (n.gone && now - n.gone >= 900) { nodes.delete(id); continue; }
      if (n.gone || n.filtered) continue;
      if (isAgent(n)) { agents.push(n); n.fx = 0; n.fy = 0; n.fz = 0; n.sw = 0; n.sx = 0; n.sy = 0; n.sz = 0; }
      else {
        n.x += (n.ax - n.x) * 0.09; n.y += (n.ay - n.y) * 0.09; n.z += (n.az - n.z) * 0.09;
        n.dx = n.x; n.dy = n.y; n.dz = n.z;
      }
    }
    if (!REDUCED) {
      for (let i = 0; i < agents.length; i++) {
        const a = agents[i];
        for (let j = i + 1; j < agents.length; j++) {
          const b = agents[j];
          let dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
          if (dx === 0 && dy === 0 && dz === 0) { dx = hash01(a.id + b.id) - 0.5; dy = 0.3; dz = 0.2; }
          const d2 = Math.max(dx * dx + dy * dy + dz * dz, 100);
          const d = Math.sqrt(d2);
          const f = d < agentSpacingPx ? (agentSpacingPx - d) * 0.006 : 0;
          a.fx += (dx / d) * f; a.fy += (dy / d) * f; a.fz += (dz / d) * f;
          b.fx -= (dx / d) * f; b.fy -= (dy / d) * f; b.fz -= (dz / d) * f;
        }
      }
    }
    for (const e of edges.values()) {
      const a = nodes.get(e.src), b = nodes.get(e.dst);
      if (!onPlane(a) || !onPlane(b)) continue;
      const aa = isAgent(a), ba = isAgent(b);
      if (aa && ba) {
        if (e.kind === "spawn" || e.kind === "reports") {
          const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
          const d = Math.max(Math.hypot(dx, dy, dz), 1), rest = sceneRadius * 0.14;
          const f = (d - rest) * 0.002;
          a.fx += (dx / d) * f; a.fy += (dy / d) * f; a.fz += (dz / d) * f;
          b.fx -= (dx / d) * f; b.fy -= (dy / d) * f; b.fz -= (dz / d) * f;
        }
      } else if (aa !== ba) {
        const ag = aa ? a : b, rn = aa ? b : a;
        const w = e.active ? 1 : e.pulse ? 0.35 : 0.015;
        ag.sw += w; ag.sx += w * rn.x; ag.sy += w * rn.y; ag.sz += w * rn.z;
      }
    }
    for (const n of agents) {
      const targetX = n.ax, targetY = n.ay, targetZ = n.az;
      n.fx += (targetX - n.x) * (n.sw ? 0.008 : 0.016);
      n.fy += (targetY - n.y) * (n.sw ? 0.008 : 0.016);
      n.fz += (targetZ - n.z) * (n.sw ? 0.008 : 0.016);
      if (n.sw > 0) {
        const k = 0.006 * Math.min(1, n.sw);
        n.fx += (n.sx / n.sw - n.x) * k; n.fy += (n.sy / n.sw - n.y) * k; n.fz += (n.sz / n.sw - n.z) * k;
      }
      const damping = REDUCED ? 0.68 : 0.84;
      n.vx = (n.vx + n.fx * simAlpha) * damping;
      n.vy = (n.vy + n.fy * simAlpha) * damping;
      n.vz = (n.vz + n.fz * simAlpha) * damping;
      const maxV = REDUCED ? 0.5 : 2.8;
      const speed = Math.hypot(n.vx, n.vy, n.vz);
      if (speed > maxV) { n.vx *= maxV / speed; n.vy *= maxV / speed; n.vz *= maxV / speed; }
      n.x += n.vx; n.y += n.vy; n.z += n.vz;
      // forces only slide an agent over its runtime's sphere (or the inner cube), and only a little way from its spot
      const ball = domainBalls.get(n.ball);
      if (cube && n.anchorDir) {
        let dir = Math.hypot(n.x, n.y, n.z) > 1e-6 ? normalize3([n.x, n.y, n.z]) : n.anchorDir;
        const c = Math.max(-1, Math.min(1, dot3(dir, n.anchorDir)));
        if (Math.acos(c) > cubeWander) {
          const perp = normalize3(dir.map((value, i) => value - n.anchorDir[i] * c));
          dir = n.anchorDir.map((value, i) => value * Math.cos(cubeWander) + perp[i] * Math.sin(cubeWander));
        }
        [n.x, n.y, n.z] = F.cubePoint(dir, cubeHalves.inner);
      } else if (ball && n.anchorDir) {
        const off = [n.x - ball.center[0], n.y - ball.center[1], n.z - ball.center[2]];
        let dir = Math.hypot(...off) > 1e-6 ? normalize3(off) : n.anchorDir;
        const c = Math.max(-1, Math.min(1, dot3(dir, n.anchorDir)));
        if (Math.acos(c) > agentWander) {
          const perp = normalize3(dir.map((value, i) => value - n.anchorDir[i] * c));
          dir = n.anchorDir.map((value, i) => value * Math.cos(agentWander) + perp[i] * Math.sin(agentWander));
        }
        [n.x, n.y, n.z] = dir.map((value, i) => ball.center[i] + value * ball.radius);
      } else {
        n.x = n.ax; n.y = n.ay; n.z = n.az;
      }
      n.dx += (n.x - n.dx) * 0.12; n.dy += (n.y - n.dy) * 0.12; n.dz += (n.z - n.dz) * 0.12;
    }
  }

  // ---- Visibility: a line is shown only while in use. Hovering an agent reveals its
  // lines faintly, and the selected line stays visible while its flow is open.
  function targetIntensity(e) {
    if (e.active) return 1;
    if (e.key === selectedKey) return 0.9;
    if (selectedAgent && (e.src === selectedAgent || e.dst === selectedAgent)) return 0.5;
    if (e.pulse) return 0.55;
    if (hover && (e.src === hover.id || e.dst === hover.id)) return 0.4;
    const resource = nodes.get(e.dst);
    if (resource && !isAgent(resource) && (resource.domains || []).length > 1) return 0.2;
    if (e.kind === "reports") return 0.18;  // the org chart stays faintly readable
    return 0;
  }

  function nodeAt(sx, sy) {
    let best = null, bestD = 18;
    for (const n of nodes.values()) {
      if (!onPlane(n) || n.foldHidden || !Number.isFinite(n.sx)) continue;
      const d = Math.hypot(n.sx - sx, n.sy - sy);
      if (d < bestD) { best = n; bestD = d; }
    }
    return best;
  }

  // Distance from a canvas point to a projected 3D edge.
  function segmentDistance(px, py, a, b) {
    const dx = b.sx - a.sx, dy = b.sy - a.sy;
    const len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((px - a.sx) * dx + (py - a.sy) * dy) / len2));
    return Math.hypot(px - (a.sx + dx * t), py - (a.sy + dy * t));
  }

  // Only lines that are currently drawn can be clicked.
  function edgeAt(sx, sy) {
    let best = null, bestD = 9;
    for (const e of edges.values()) {
      if (e.intensity < 0.05) continue;  // any line still drawn can be clicked
      const a = nodes.get(e.src), b = nodes.get(e.dst);
      if (!onPlane(a) || !onPlane(b) || !Number.isFinite(a.sx) || !Number.isFinite(b.sx)) continue;
      const d = segmentDistance(sx, sy, a, b);
      if (d < bestD) { best = e; bestD = d; }
    }
    return best;
  }

  function drawGlow(x, y, r, color, alpha) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r * 3);
    g.addColorStop(0, withAlpha(color, alpha));
    g.addColorStop(1, withAlpha(color, 0));
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(x, y, r * 3, 0, Math.PI * 2); ctx.fill();
  }

  function withAlpha(color, a) {
    // Works for hex and for rgb()/rgba() from computed styles.
    const m = color.match(/rgba?\(([^)]+)\)/);
    if (m) {
      const parts = m[1].split(/[ ,\/]+/).filter(Boolean);
      return `rgba(${parts[0]}, ${parts[1]}, ${parts[2]}, ${a})`;
    }
    const hex = color.replace("#", "");
    const full = hex.length === 3 ? hex.split("").map(c => c + c).join("") : hex;
    const r = parseInt(full.slice(0, 2), 16), g = parseInt(full.slice(2, 4), 16), b = parseInt(full.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }

  function drawCloudIcon(x, y, size, color) {
    const s = size;
    ctx.save();
    ctx.lineWidth = Math.max(1, s * 0.13);
    ctx.strokeStyle = color;
    ctx.fillStyle = withAlpha(colors.bg, 0.92);
    ctx.beginPath();
    ctx.moveTo(x - s * 0.46, y + s * 0.22);
    ctx.lineTo(x - s * 0.46, y + s * 0.08);
    ctx.quadraticCurveTo(x - s * 0.46, y - s * 0.06, x - s * 0.31, y - s * 0.06);
    ctx.quadraticCurveTo(x - s * 0.25, y - s * 0.35, x + s * 0.03, y - s * 0.3);
    ctx.quadraticCurveTo(x + s * 0.24, y - s * 0.28, x + s * 0.28, y - s * 0.05);
    ctx.quadraticCurveTo(x + s * 0.49, y - s * 0.08, x + s * 0.48, y + s * 0.13);
    ctx.lineTo(x + s * 0.48, y + s * 0.22);
    ctx.closePath();
    ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  function drawCellMesh() {
    const entries = [...domainSites.entries()];
    const envelope = surfaceRadius();
    const samples = 240;
    const distanceSquared = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
    for (let i = 0; i < entries.length; i++) for (let j = i + 1; j < entries.length; j++) {
      const [domain, site] = entries[i], [otherDomain, otherSite] = entries[j];
      const delta = otherSite.map((value, axis) => value - site[axis]);
      const length = Math.hypot(...delta);
      if (!length) continue;
      const normal = delta.map(value => value / length);
      const offset = (dot3(otherSite, otherSite) - dot3(site, site)) / (2 * length);
      if (Math.abs(offset) >= envelope) continue;
      const center = normal.map(value => value * offset);
      const radius = Math.sqrt(envelope * envelope - offset * offset);
      const axis = Math.abs(normal[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
      const u = normalize3(cross3(normal, axis)), v = cross3(normal, u);
      const points = [];
      for (let k = 0; k < samples; k++) {
        const angle = k / samples * Math.PI * 2;
        const point = center.map((value, dim) => value + radius * (Math.cos(angle) * u[dim] + Math.sin(angle) * v[dim]));
        const ownDistance = distanceSquared(point, site);
        const nearest = entries.every(([candidate, candidateSite]) =>
          candidate === domain || candidate === otherDomain || ownDistance <= distanceSquared(point, candidateSite) + envelope * envelope * 0.002);
        points.push(nearest ? cameraPoint(point) : null);
      }
      const validCount = points.filter(Boolean).length;
      if (!validCount) continue;
      const paths = [];
      if (validCount === samples) {
        paths.push({ points, closed: true });
      } else {
        const start = points.findIndex(point => !point);
        let path = [];
        for (let step = 1; step <= samples; step++) {
          const point = points[(start + step) % samples];
          if (point) path.push(point);
          else if (path.length > 1) { paths.push({ points: path, closed: false }); path = []; }
          else path = [];
        }
        if (path.length > 1) paths.push({ points: path, closed: false });
      }
      ctx.fillStyle = withAlpha(domainColor(domain), 0.018);
      ctx.strokeStyle = withAlpha(domainColor(domain), 0.065);
      ctx.lineWidth = 0.8;
      for (const path of paths) {
        ctx.beginPath();
        ctx.moveTo(path.points[0].x, path.points[0].y);
        for (let k = 1; k < path.points.length; k++) ctx.lineTo(path.points[k].x, path.points[k].y);
        if (path.closed) ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  function drawDomains() {
    for (const [domain, site] of domainSites) {
      const color = domainColor(domain), meta = domainMeta.get(domain) || { count: 0, cloud: false };
      const ball = domainBalls.get(domain);   // the name sits just above the runtime's own sphere
      let labelPoint = ball ? cameraPoint([ball.center[0], ball.center[1] - ball.radius - 16, ball.center[2]])
                            : cameraPoint([site[0], site[1] - sceneRadius * 0.28, site[2]]);
      if (isCube()) {   // on the cube: just above the runtime's agents as they appear on screen
        let top = Infinity, sumX = 0, count = 0;
        for (const n of nodes.values()) {
          if (!onPlane(n) || !isAgent(n) || domainOf(n) !== domain || !Number.isFinite(n.sx)) continue;
          top = Math.min(top, n.sy - radiusOf(n)); sumX += n.sx; count++;
        }
        if (count) labelPoint = { x: sumX / count, y: top - 16 };
      }
      ctx.font = "600 11px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillStyle = withAlpha(color, 0.94);
      const label = `${domainLabel(domain)} · ${meta.count}`;
      ctx.fillText(label, labelPoint.x, labelPoint.y);
      if (meta.cloud) drawCloudIcon(labelPoint.x + ctx.measureText(label).width / 2 + 13, labelPoint.y - 4, 15, color);
    }
    ctx.textAlign = "start";
  }

  function convexHull2D(points) {
    const sorted = [...points].sort((a, b) => a.x - b.x || a.y - b.y);
    if (sorted.length <= 2) return sorted;
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const lower = [], upper = [];
    for (const point of sorted) {
      while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], point) <= 0) lower.pop();
      lower.push(point);
    }
    for (let i = sorted.length - 1; i >= 0; i--) {
      const point = sorted[i];
      while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], point) <= 0) upper.pop();
      upper.push(point);
    }
    lower.pop(); upper.pop();
    return lower.concat(upper);
  }

  // Concentric wireframe shells (strata): the inner agent shell (dotted), the resource shell (solid, muted) and,
  // when there are any, the outer .md shell (dashed, in the accent colour). Each is an outline
  // plus rings that turn with the camera; the near half of every ring is brighter than the far half.
  const LAT = Math.SQRT1_2;   // latitude rings at ±45°
  const SHELL_RINGS = [
    t => [Math.cos(t), 0, Math.sin(t)],     // equator
    t => [Math.cos(t), Math.sin(t), 0],     // meridian through x
    t => [0, Math.sin(t), Math.cos(t)],     // meridian through z
  ];
  const SKILL_RINGS = [...SHELL_RINGS,
    t => [Math.cos(t) * LAT, LAT, Math.sin(t) * LAT],
    t => [Math.cos(t) * LAT, -LAT, Math.sin(t) * LAT],
  ];
  function drawShells() {
    const shells = [{ radius: surfaceRadius(), dash: [], color: colors.muted, rings: SHELL_RINGS,
                      label: "files \u00b7 tools" }];
    for (const [domain, ball] of domainBalls) {
      shells.unshift({ center: ball.center, radius: ball.radius, dash: [], color: domainColor(domain), rings: SHELL_RINGS,
                       label: "" });
    }
    if ([...nodes.values()].some(n => onPlane(n) && isMarkdown(n))) {
      shells.push({ radius: surfaceRadius() * MD_SHELL, dash: [3, 4], color: colors.accent,
                    rings: SKILL_RINGS, label: ".md \u00b7 skills" });
    }
    const alpha = outlineOpacity;
    ctx.save();
    ctx.lineWidth = 0.9;
    ctx.font = "10px system-ui, sans-serif"; ctx.textAlign = "center";
    for (const shell of shells) {
      const center = shell.center || [0, 0, 0], c = cameraPoint(center);
      const r = shell.radius * c.scale * view.k;
      ctx.setLineDash(shell.dash);
      ctx.strokeStyle = withAlpha(shell.color, alpha);
      ctx.beginPath(); ctx.arc(c.x, c.y, r, 0, Math.PI * 2); ctx.stroke();
      if (shell.label) {
        ctx.fillStyle = withAlpha(shell.color, 0.45 + alpha * 0.55);   // the names stay readable
        ctx.fillText(shell.label, c.x, c.y - r - 6);
      }
      for (const ring of shell.rings) {
        const front = new Path2D(), back = new Path2D();
        let prev = null;
        for (let i = 0; i <= 96; i++) {
          const p = cameraPoint(ring(i / 96 * Math.PI * 2).map((v, k) => center[k] + v * shell.radius));
          if (prev) {
            const path = prev.depth + p.depth > 2 * c.depth ? front : back;   // near half of this shell
            path.moveTo(prev.x, prev.y); path.lineTo(p.x, p.y);
          }
          prev = p;
        }
        ctx.strokeStyle = withAlpha(shell.color, alpha); ctx.stroke(front);
        ctx.strokeStyle = withAlpha(shell.color, alpha * 0.4); ctx.stroke(back);
      }
    }
    ctx.restore();
  }

  // Cube layout: the same strata as nested wireframe cubes, 12 edges each, at the Outline knob's opacity. The inner
  // agent cube is dotted, the resource cube solid, the .md cube dashed in the accent colour; near edges are brighter.
  function drawCubes() {
    const cubes = [{ half: cubeHalves.inner, dash: [2, 3], color: colors.muted, label: "" },
                   { half: cubeHalves.mid, dash: [], color: colors.muted, label: "files · tools" }];
    if ([...nodes.values()].some(n => onPlane(n) && isMarkdown(n))) {
      cubes.push({ half: cubeHalves.outer, dash: [3, 4], color: colors.accent, label: ".md · skills" });
    }
    // The cubes are the point of Cube mode, so they stay visible at the slider's faint default; the slider only raises them.
    const alpha = Math.max(outlineOpacity, 0.3), c = cameraPoint([0, 0, 0]);
    ctx.save();
    ctx.lineWidth = 0.9;
    ctx.font = "10px system-ui, sans-serif"; ctx.textAlign = "center";
    for (const cube of cubes) {
      const front = new Path2D(), back = new Path2D();
      let top = Infinity, left = Infinity, right = -Infinity;
      for (const [a3, b3] of F.cubeEdges(cube.half)) {
        const a = cameraPoint(a3), b = cameraPoint(b3);
        const path = a.depth + b.depth > 2 * c.depth ? front : back;
        path.moveTo(a.x, a.y); path.lineTo(b.x, b.y);
        top = Math.min(top, a.y, b.y); left = Math.min(left, a.x, b.x); right = Math.max(right, a.x, b.x);
      }
      ctx.setLineDash(cube.dash);
      ctx.strokeStyle = withAlpha(cube.color, alpha); ctx.stroke(front);
      ctx.strokeStyle = withAlpha(cube.color, alpha * 0.4); ctx.stroke(back);
      if (cube.label) {
        ctx.fillStyle = withAlpha(cube.color, 0.45 + alpha * 0.55);   // the names stay readable
        ctx.fillText(cube.label, (left + right) / 2, top - 6);
      }
    }
    ctx.restore();
  }

  // Each folder or tool family with two or more members gets a faint hull and a name. Clicking the
  // name folds the group into one node with a count, and clicking it again spreads it back out.
  function drawResourceClusterHints(labelKeys) {
    const clusters = new Map();
    for (const n of nodes.values()) {
      if (isAgent(n) || !onPlane(n) || !n.surfaceCluster || !Number.isFinite(n.sx)) continue;
      const members = clusters.get(n.surfaceCluster) || [];
      members.push(n);
      clusters.set(n.surfaceCluster, members);
    }
    clusterLabels = [];
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.lineCap = "round";
    // Groups in use claim label space first, then the biggest; a label past the cap, or one that would overlap one
    // already drawn, waits until you hover its group (or it is folded).
    const inUse = members => members.some(n => n.recent);
    const ordered = [...clusters].filter(([, members]) => members.length >= 2)
      .sort((a, b) => inUse(b[1]) - inUse(a[1]) || b[1].length - a[1].length || a[0].localeCompare(b[0]));
    for (const [key, members] of ordered) {
      const colorWeights = Object.create(null);
      for (const n of members) for (const [domain, weight] of Object.entries(n.domainWeights || {})) {
        colorWeights[domain] = (colorWeights[domain] || 0) + Number(weight || 0);
      }
      const dominant = Object.keys(colorWeights).sort((a, b) => colorWeights[b] - colorWeights[a])[0];
      const color = dominant ? domainColor(dominant) : colors.line;
      const isFolded = folded.has(key);
      const shown = isFolded ? members.filter(n => !n.foldHidden) : members;
      const points = shown.map(n => ({ x: n.sx, y: n.sy }));
      if (!isFolded && points.length === 2) {
        ctx.beginPath(); ctx.moveTo(points[0].x, points[0].y); ctx.lineTo(points[1].x, points[1].y);
        ctx.strokeStyle = withAlpha(color, 0.075); ctx.lineWidth = 8; ctx.stroke();
        ctx.strokeStyle = withAlpha(color, 0.2); ctx.lineWidth = 0.8; ctx.stroke();
      } else if (!isFolded) {
        const hull = convexHull2D(points);
        const center = points.reduce((sum, point) => ({ x: sum.x + point.x / points.length, y: sum.y + point.y / points.length }), { x: 0, y: 0 });
        const padded = hull.map(point => {
          const dx = point.x - center.x, dy = point.y - center.y, length = Math.hypot(dx, dy) || 1;
          return { x: point.x + dx / length * 7, y: point.y + dy / length * 7 };
        });
        ctx.beginPath(); ctx.moveTo(padded[0].x, padded[0].y);
        for (let i = 1; i < padded.length; i++) ctx.lineTo(padded[i].x, padded[i].y);
        ctx.closePath();
        ctx.fillStyle = withAlpha(color, 0.022); ctx.fill();
        ctx.strokeStyle = withAlpha(color, 0.2); ctx.lineWidth = 0.85; ctx.stroke();
      }
      // name above the group, brighter toward the front
      const top = points.reduce((best, point) => (point.y < best.y ? point : best), points[0]);
      const left = Math.min(...points.map(point => point.x)), right = Math.max(...points.map(point => point.x));
      const depth = shown.reduce((sum, n) => sum + n.depth, 0) / shown.length;
      const near = Math.max(0, Math.min(1, (depth / sceneRadius + 1) / 2));
      const text = `${truncate(members[0].groupLabel || members[0].group || key, 22)} · ${members.length}`;
      ctx.font = "10px system-ui, sans-serif";
      const w = ctx.measureText(text).width, h = 12;
      const x = (left + right) / 2 - w / 2, y = top.y - (isFolded ? 22 : 14) - h;
      const hot = hoverLabel === key;
      const asked = hot || isFolded || (hover && hover.surfaceCluster === key);
      if (!asked && labelKeys && !labelKeys.has("cluster:" + key)) continue;
      const overlaps = clusterLabels.some(l => x < l.x + l.w && x + w > l.x && y < l.y + l.h && y + h > l.y);
      if (overlaps && !asked) continue;
      ctx.globalAlpha = hot ? 1 : 0.3 + 0.5 * near;
      ctx.fillStyle = hot ? colors.ink : isFolded ? withAlpha(color, 0.95) : colors.muted;
      ctx.fillText(text, x, y + 10);
      if (hot || isFolded) ctx.fillRect(x, y + h + 1, w, hot ? 1 : 0.6);
      ctx.globalAlpha = 1;
      clusterLabels.push({ key, x: x - 3, y: y - 2, w: w + 6, h: h + 5 });
    }
    ctx.restore();
  }

  function clusterLabelAt(sx, sy) {
    for (let i = clusterLabels.length - 1; i >= 0; i--) {
      const l = clusterLabels[i];
      if (sx >= l.x && sx <= l.x + l.w && sy >= l.y && sy <= l.y + l.h) return l.key;
    }
    return null;
  }

  function toggleFold(key) {
    if (folded.has(key)) folded.delete(key); else folded.add(key);
    saveFolded();
    layoutScene();
    simAlpha = Math.max(simAlpha, 0.3);
  }

  function draw(now) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    for (const n of nodes.values()) {
      if (n.gone) continue;
      const p = cameraPoint([n.dx, n.dy, n.dz]);
      n.sx = p.x; n.sy = p.y; n.depth = p.depth; n.projectScale = p.scale;
    }
    const cube = isCube();
    if (!cube) drawCellMesh();   // the dividers are circles on the sphere envelope: on the cube they are dropped
    drawDomains();
    if (cube) drawCubes(); else drawShells();
    const labelKeys = frameLabels();
    drawResourceClusterHints(labelKeys);

    ctx.globalCompositeOperation = colors.crisp ? "source-over" : "lighter";
    for (const e of edges.values()) {
      const a = nodes.get(e.src), b = nodes.get(e.dst);
      if (!a || !b) continue;
      if (a.filtered || b.filtered) { e.intensity = 0; continue; }   // hidden with its node
      const target = targetIntensity(e);
      e.intensity += (target - e.intensity) * 0.08;
      const color = colors["edge_" + e.kind] || colors.accent;
      const fade = (a.gone ? 1 - (now - a.gone) / 900 : 1) * (b.gone ? 1 - (now - b.gone) / 900 : 1);
      const alpha = Math.max(0, e.intensity * fade);
      if (alpha < 0.02 || !Number.isFinite(a.sx) || !Number.isFinite(b.sx)) continue;
      const picked = e.key === selectedKey;
      ctx.lineWidth = picked ? 2.8 : e.active ? 2 : 1;
      ctx.strokeStyle = withAlpha(color, picked ? Math.max(alpha, 0.82) : alpha * 0.85);
      ctx.beginPath(); ctx.moveTo(a.sx, a.sy); ctx.lineTo(b.sx, b.sy); ctx.stroke();
      if (e.active) {
        const t = (now % 1400) / 1400;
        const p = cameraPoint([a.dx + (b.dx - a.dx) * t, a.dy + (b.dy - a.dy) * t, a.dz + (b.dz - a.dz) * t]);
        ctx.fillStyle = withAlpha(color, alpha);
        ctx.beginPath(); ctx.arc(p.x, p.y, 2.2 * p.scale, 0, Math.PI * 2); ctx.fill();
      }
    }
    ctx.globalCompositeOperation = "source-over";
    drawBeams(now);

    const drawNodes = [...nodes.values()].filter(n => onPlane(n) && !n.foldHidden).sort((a, b) => a.depth - b.depth);
    for (const n of drawNodes) {
      const life = Math.min(1, (now - n.born) / 600);
      if (life <= 0) continue;
      const agent = isAgent(n);
      const radius = (radiusOf(n) + (n.foldCount ? 4 : 0)) * Math.max(0.72, Math.min(1.3, n.projectScale || 1));
      const color = nodeColor(n), outline = agent ? domainColor(domainOf(n)) : colors.line;
      const selected = selectedItems.has(n.id) || selectedAgent === n.id;
      n.drawR = radius;
      if (n.id === JEV_NODE) {   // Jev: a square cyan lens with a cross-hair, at full strength
        ctx.globalAlpha = life;
        ctx.globalCompositeOperation = "source-over";
        drawJevNode(n, radius, n === hover ? colors.ink : selected ? colors.accent : null, n === hover || selected ? 2.5 : 1.5);
        ctx.globalAlpha = 1;
        continue;
      }
      ctx.globalAlpha = life * (agent ? 1 : colors.crisp ? 0.75 : 0.4);
      if (agent && !colors.crisp) {
        ctx.globalCompositeOperation = "lighter";
        drawGlow(n.sx, n.sy, radius, color, 0.32);
      }
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = agent && colors.agentFill ? colors.agentFill : color;
      ctx.strokeStyle = n === hover ? colors.ink : selected ? colors.accent : outline;
      ctx.lineWidth = n === hover || selected ? 2.5 : agent ? colors.agentRing : 0.8;
      if (n.kind === "skill") {   // skills are squares, so their shell reads as its own layer
        const pad = n === hover || selected ? 3 : 1;
        ctx.fillRect(n.sx - radius, n.sy - radius, radius * 2, radius * 2);
        ctx.strokeRect(n.sx - radius - pad, n.sy - radius - pad, (radius + pad) * 2, (radius + pad) * 2);
      } else {
        ctx.beginPath(); ctx.arc(n.sx, n.sy, radius, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(n.sx, n.sy, radius + (n === hover || selected ? 3 : 1), 0, Math.PI * 2); ctx.stroke();
      }
      if (n.foldCount) {   // a folded group: its member count inside the node
        ctx.globalAlpha = life;
        ctx.font = "bold 10px system-ui, sans-serif"; ctx.textAlign = "center";
        ctx.fillStyle = colors.bg;
        ctx.fillText(String(n.foldCount), n.sx, n.sy + 3.5);
      }
      if (agent) drawAgentLogo(ctx, n.sx, n.sy, Math.max(8, Math.min(16, radius * 1.42)), agentBrand(n), true);
      if (n.cloud || n.environment === "cloud") drawCloudIcon(n.sx + radius * 0.78, n.sy - radius * 0.82, 13, outline);
      if (agent && n !== hover && labelKeys.has(n.id)) {
        ctx.font = n.kind === "subagent" ? "10px system-ui, sans-serif" : "11px system-ui, sans-serif";
        ctx.textAlign = "center"; ctx.fillStyle = colors.muted;
        ctx.fillText(String(n.name || n.label || "").slice(0, 4), n.sx, n.sy + radius + 13);   // full name on hover
      }
      ctx.globalAlpha = 1;
    }
    ctx.textAlign = "start";
    drawJevCues(now);
    if (hover) drawLabel(hover);
  }

  // The names drawn this frame, at most MAX_LABELS: agents first (lead tiers first), then the groups in use, then the
  // biggest groups (filters.js pickLabels). Hovering a node or a group still names it.
  function frameLabels() {
    const items = [], groups = new Map();
    for (const n of nodes.values()) {
      if (!onPlane(n) || n.foldHidden) continue;
      if (isAgent(n)) { items.push({ key: n.id, agent: true, tier: n.tier }); continue; }
      if (!n.surfaceCluster) continue;
      const group = groups.get(n.surfaceCluster) || { key: "cluster:" + n.surfaceCluster, active: false, weight: 0 };
      group.weight = n.surfaceClusterSize || 1;
      group.active = group.active || !!n.recent;
      groups.set(n.surfaceCluster, group);
    }
    for (const group of groups.values()) if (group.weight >= 2) items.push(group);
    if (F) return F.pickLabels(items, MAX_LABELS);
    const agentCount = items.filter(it => it.agent).length;   // without filters.js: the old rule
    return new Set(items.filter(it => !it.agent || agentCount <= MAX_LABELS || (it.tier !== null && it.tier <= 1)).map(it => it.key));
  }

  function radiusOf(n) {
    if (n.id === JEV_NODE) return 7;
    const base = own(KIND_RADIUS, n.kind) || 5;
    return isAgent(n) && n.tier !== null ? base + (n.tier === 0 ? 3 : n.tier === 1 ? 1.5 : 0) : base;
  }

  function truncate(s, max) { s = String(s); return s.length > max ? s.slice(0, max - 1) + "\u2026" : s; }

  function drawLabel(n) {
    const lines = isAgent(n)
      ? [n.name || n.label, [domainLabel(domainOf(n)), n.role, n.model, n.state, n.environment === "cloud" ? "cloud" : ""].filter(Boolean).join(" \u00b7 ") || n.kind]
      : [n.name || n.label, [n.kind, n.groupLabel && n.groupLabel !== n.kind ? n.groupLabel : "",
          n.surfaceClusterSize > 1 ? `${n.surfaceClusterSize} related resources` : "",
          n.domains && n.domains.length ? n.domains.map(domainLabel).join(" / ") : "",
          n.cloud ? "used in cloud" : ""].filter(Boolean).join(" \u00b7 ")];
    const sx = n.sx, sy = n.sy;
    ctx.font = "13px system-ui, sans-serif";
    const w = Math.max(...lines.map(l => ctx.measureText(l).width)) + 16;
    const h = 40;
    let x = sx + 14, y = sy - h - 6;
    if (x + w > width - 8) x = sx - w - 14;
    if (y < 8) y = sy + 14;
    ctx.fillStyle = colors.bg;
    ctx.strokeStyle = colors.line;
    ctx.lineWidth = 1;
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    ctx.fillStyle = colors.ink;
    ctx.fillText(lines[0], x + 8, y + 16);
    ctx.fillStyle = colors.muted;
    ctx.fillText(lines[1], x + 8, y + 32);
  }

  function resize() {
    const rect = wrap.getBoundingClientRect();
    width = Math.max(1, rect.width);
    height = Math.max(1, rect.height);
    dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    layoutScene();
  }

  function loop(now) {
    requestAnimationFrame(loop);
    if (!active) return;
    syncJevKeep(now);
    step(now);
    draw(now);
    updateJevLine(now);
  }

  // ---- Pointer: drag through both poles to rotate, shift-drag to pan, wheel to zoom.
  canvas.addEventListener("pointerdown", e => {
    canvas.setPointerCapture(e.pointerId);
    const p = localPoint(e);
    drag = { sx: p.sx, sy: p.sy, vx: view.x, vy: view.y, yaw: view.yaw, pitch: view.pitch,
      mode: e.shiftKey || e.button === 1 ? "pan" : "rotate", moved: false };
    dragged = false;
  });

  canvas.addEventListener("pointermove", e => {
    const p = localPoint(e);
    pointer = p;
    if (drag) {
      const dx = p.sx - drag.sx, dy = p.sy - drag.sy;
      if (!drag.moved && Math.hypot(dx, dy) > 4) drag.moved = true;
      if (drag.moved) {
        if (drag.mode === "pan") {
          view.x = drag.vx + dx;
          view.y = drag.vy + dy;
        } else {
          view.yaw = drag.yaw + dx * 0.006;
          view.pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, drag.pitch + dy * 0.006));
        }
        hover = null;
        canvas.style.cursor = "grabbing";
        return;
      }
    }
    hoverLabel = clusterLabelAt(pointer.sx, pointer.sy);
    hover = hoverLabel ? null : nodeAt(pointer.sx, pointer.sy);
    const onEdge = !hover && !hoverLabel && edgeAt(pointer.sx, pointer.sy);
    canvas.style.cursor = hover || hoverLabel || onEdge ? "pointer" : "default";
  });

  canvas.addEventListener("pointerup", () => {
    dragged = !!(drag && drag.moved);
    drag = null;
  });
  canvas.addEventListener("pointercancel", () => { drag = null; dragged = false; });
  canvas.addEventListener("pointerleave", () => { if (!drag) { hover = null; hoverLabel = null; pointer = null; } });

  canvas.addEventListener("click", e => {
    if (dragged) { dragged = false; return; }  // a pan is not a click
    const label = pointer && clusterLabelAt(pointer.sx, pointer.sy);
    if (label) { toggleFold(label); return; }
    if (hover && (e.ctrlKey || e.metaKey)) { toggleNodeSelection(hover); return; }
    if (hover && isAgent(hover)) { selectAgent(hover); return; }
    if (hover) { selectNodeInfo(hover); return; }
    const edge = pointer && edgeAt(pointer.sx, pointer.sy);
    if (edge) selectEdge(edge);
  });

  const centerButton = wrap.querySelector('[data-camera-view="center"]');

  // The Outline knob: opacity of both sphere wireframes, remembered per browser (default 1%).
  const outlineInput = wrap.querySelector("#outline-opacity");
  const outlineOutput = wrap.querySelector('output[for="outline-opacity"]');
  let outlineOpacity = 0.01;
  try {
    const saved = parseFloat(localStorage.getItem(OUTLINE_KEY));
    if (Number.isFinite(saved)) outlineOpacity = Math.max(0, Math.min(100, saved)) / 100;
  } catch { /* storage blocked */ }
  function showOutline() {
    const percent = Math.round(outlineOpacity * 100);
    if (outlineInput) outlineInput.value = String(percent);
    if (outlineOutput) outlineOutput.textContent = percent + "%";
  }
  showOutline();
  if (outlineInput) outlineInput.addEventListener("input", () => {
    outlineOpacity = Number(outlineInput.value) / 100;
    showOutline();
    try { localStorage.setItem(OUTLINE_KEY, String(Math.round(outlineOpacity * 100))); } catch { /* storage blocked */ }
  });

  function centerNode(node) {
    if (!onPlane(node)) return;
    cameraTargetId = node.id;
    view.x = 0;
    view.y = 0;
    hover = null;
    pointer = null;
  }

  function selectedCenterNode() {
    const selected = [...selectedItems.values()];
    if (selected.length) return selected[selected.length - 1];
    if (selectedAgent) return nodes.get(selectedAgent) || null;
    const edge = selectedKey && edges.get(selectedKey);
    return edge ? (nodes.get(edge.dst) || nodes.get(edge.src) || null) : null;
  }

  function syncCenterButton() {
    if (centerButton) centerButton.disabled = !selectedCenterNode();
  }

  function centerSelection() { centerNode(selectedCenterNode()); }

  function resetView() {
    view = { x: 0, y: 0, k: 1, yaw: -0.42, pitch: 0.42 };
    cameraTargetId = null;
  }

  canvas.addEventListener("dblclick", e => {
    const p = localPoint(e);
    if (!nodeAt(p.sx, p.sy) && !edgeAt(p.sx, p.sy)) closeFlow();
  });
  for (const button of wrap.querySelectorAll("[data-camera-view]")) {
    button.addEventListener("click", () => {
      if (button.dataset.cameraView === "zenith") view.pitch = Math.PI / 2;
      else if (button.dataset.cameraView === "nadir") view.pitch = -Math.PI / 2;
      else if (button.dataset.cameraView === "center") centerSelection();
      else resetView();
      hover = null;
      pointer = null;
    });
  }

  canvas.addEventListener("wheel", e => {
    e.preventDefault();
    const k2 = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, view.k * Math.exp(-e.deltaY * 0.0015)));
    const p = localPoint(e);
    const px = p.sx - width / 2, py = p.sy - height / 2;
    // Keep the point under the pointer where it is while zooming.
    view.x = px - (px - view.x) * (k2 / view.k);
    view.y = py - (py - view.y) * (k2 / view.k);
    view.k = k2;
  }, { passive: false });

  // ---- Flow window: the calls on one line, plus a lane diagram of the agent's last 30 minutes.
  function selectEdge(edge) {
    selectedItems.clear();
    selectedKey = edge.key;
    selectedAgent = null;
    syncCenterButton();
    startFlow();
  }

  function selectAgent(node) {
    selectedItems.clear();
    selectedAgent = node.id;
    selectedKey = null;
    syncCenterButton();
    startFlow();
  }

  function selectNodeInfo(node) {
    selectedItems.clear();
    selectedItems.set(node.id, node);
    selectedAgent = null;
    selectedKey = null;
    syncCenterButton();
    clearInterval(flowTimer);
    flowTimer = null;
    renderSelectionPanel();
  }

  function toggleNodeSelection(node) {
    if (!selectedItems.size && selectedAgent && selectedAgent !== node.id) {
      const current = nodes.get(selectedAgent);
      if (current) selectedItems.set(current.id, current);
    }
    if (selectedItems.has(node.id)) selectedItems.delete(node.id);
    else selectedItems.set(node.id, node);
    selectedAgent = null;
    selectedKey = null;
    syncCenterButton();
    clearInterval(flowTimer);
    flowTimer = null;
    if (selectedItems.size) renderSelectionPanel();
    else closeFlow();
  }

  function startFlow() {
    panel.hidden = false;
    clearInterval(flowTimer);
    flowTimer = setInterval(fetchFlow, POLL_MS);
    fetchFlow();
  }

  function closeFlow() {
    selectedKey = null;
    selectedAgent = null;
    selectedItems.clear();
    clearInterval(flowTimer);
    flowTimer = null;
    panel.hidden = true;
    syncCenterButton();
  }

  function nodeFilePath(node) {
    if (node.kind === "doc" && String(node.id).startsWith("doc:")) return String(node.id).slice(4);
    if (node.kind === "area" && node.id === "area:shared") return node.label || "";
    return "";
  }

  function containingFolder(path) {
    const normalized = String(path || "").replace(/\\/g, "/").replace(/\/$/, "");
    const slash = normalized.lastIndexOf("/");
    return slash > 0 ? normalized.slice(0, slash) : "";
  }

  function appendInfoRow(list, name, value) {
    if (value == null || value === "") return;
    const term = el("dt", "selection-label", name);
    const detail = el("dd", "selection-value", String(value));
    list.append(term, detail);
  }

  async function requestOpenFolder(node, status) {
    status.textContent = "Opening folder…";
    try {
      const res = await fetch("/api/open-folder", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: node.id }), cache: "no-store",
      });
      const raw = await res.text();
      let data = {};
      try { data = raw ? JSON.parse(raw) : {}; } catch {}
      if (!res.ok) {
        const reason = data.error || res.statusText || `HTTP ${res.status}`;
        throw new Error(reason);
      }
      if (!data.folder) throw new Error("server did not return a folder path");
      status.textContent = `Opened ${data.folder}`;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      status.textContent = `Could not open that folder: ${reason}`;
    }
  }

  function renderSelectionPanel() {
    panel.hidden = false;
    const head = el("div", "flow-head");
    head.append(el("div", "flow-title", `Selected items · ${selectedItems.size}`),
                el("div", "flow-kind", "Ctrl-click or Command-click nodes to add or remove them."));
    const actions = el("div", "flow-actions");
    actions.append(button("Close", closeFlow));
    head.append(actions);

    const cards = [...selectedItems.values()].map(node => {
      const card = el("section", "selection-card");
      const cardHead = el("div", "selection-card-head");
      cardHead.append(el("div", "selection-item-title", node.name || node.label || node.id));
      const remove = button("×", () => {
        selectedItems.delete(node.id);
        if (selectedItems.size) renderSelectionPanel(); else closeFlow();
      });
      remove.className = "selection-remove";
      remove.title = "Remove from selection";
      remove.setAttribute("aria-label", `Remove ${node.name || node.label || node.id}`);
      cardHead.append(remove);
      card.append(cardHead);

      const details = el("dl", "selection-details");
      appendInfoRow(details, "Kind", node.kind);
      if (isAgent(node)) {
        appendInfoRow(details, "Runtime", domainLabel(domainOf(node)));
        appendInfoRow(details, "State", node.state);
        appendInfoRow(details, "Role", node.role);
        appendInfoRow(details, "Model", node.model);
        appendInfoRow(details, "Environment", node.environment);
      } else {
        appendInfoRow(details, "Space", node.space === "shared" ? "Shared" : domainLabel(node.space || domainOf(node)));
        appendInfoRow(details, "Group", node.groupLabel || node.group);
        appendInfoRow(details, "Used by", (node.domains || []).map(domainLabel).join(" / "));
        if (node.cloud) appendInfoRow(details, "Cloud", "Used by cloud agents");
      }
      const path = nodeFilePath(node);
      appendInfoRow(details, "Path", path);
      if (node.kind === "doc") appendInfoRow(details, "Containing folder", containingFolder(path));
      appendInfoRow(details, "ID", node.id);
      card.append(details);

      const status = el("div", "selection-status");
      const itemActions = el("div", "flow-actions selection-actions");
      if (node.jobId) {
        itemActions.append(button("Open agent", () => onOpen(node.jobId)),
                           button("Watch live", () => onWatch(node.jobId, node.name || node.label)));
      }
      itemActions.append(button("Center", () => centerNode(node)));
      if (node.kind === "doc" || node.id === "area:shared") {
        itemActions.append(button(node.kind === "doc" ? "Open containing folder" : "Open shared folder",
                                  () => requestOpenFolder(node, status)));
      }
      if (itemActions.childElementCount) card.append(itemActions, status);
      return card;
    });
    const list = el("div", "selection-list");
    list.replaceChildren(...cards);
    panel.replaceChildren(head, list);
  }

  // The agent's own view: its lanes and its newest calls across everything it touched.
  async function fetchAgent() {
    const node = nodes.get(selectedAgent);
    if (!node) { closeFlow(); return; }
    try {
      const res = await fetch("/api/flow?src=" + encodeURIComponent(node.id), { cache: "no-store" });
      if (res.ok && selectedAgent === node.id) renderAgentFlow(node, (await res.json()).agent || []);
    } catch (err) {
      /* server down: keep the last rows */
    }
  }

  function renderAgentFlow(node, agentEvents) {
    const head = el("div", "flow-head");
    head.append(el("div", "flow-title", node.name || node.label),
                el("div", "flow-kind", `${node.kind}${node.state ? " · " + node.state : ""} · ${agentEvents.length} recent calls`));
    const actions = el("div", "flow-actions");
    if (node.jobId) {
      actions.append(button("Open agent", () => onOpen(node.jobId)),
                     button("Watch live", () => onWatch(node.jobId, node.name || node.label)));
    }
    actions.append(button("Center", () => centerNode(node)));
    actions.append(button("Close", closeFlow));
    head.append(actions);
    const newest = [...agentEvents].reverse().slice(0, 40).map(c => {
      const row = el("li", "flow-row" + (c.ms == null ? " running" : ""));
      row.append(el("div", "flow-when", ago(c.at)),
                 el("div", "flow-tool", `${c.tool} → ${labelOf(c.dst)}`),
                 el("div", "flow-detail", c.detail || "(no detail)"),
                 el("div", "flow-ms", c.ms == null ? "running" : (c.ms / 1000).toFixed(1) + "s"));
      return row;
    });
    const list = el("ul", "flow-list");
    list.replaceChildren(...(newest.length ? newest : [el("li", "flow-empty", "no calls in the last 6 hours")]));
    panel.replaceChildren(head, renderLanes({ dst: null }, agentEvents), list);
  }

  async function fetchFlow() {
    if (selectedAgent) { await fetchAgent(); return; }
    const edge = selectedKey && edges.get(selectedKey);
    if (!edge) { if (selectedKey) closeFlow(); return; }  // the edge went away
    const q = new URLSearchParams({ src: edge.src, dst: edge.dst, kind: edge.kind });
    try {
      const res = await fetch("/api/flow?" + q.toString(), { cache: "no-store" });
      if (res.ok && selectedKey === edge.key) renderFlow(edge, await res.json());
    } catch (err) {
      /* server down: keep the last rows */
    }
  }

  function labelOf(id) {
    const n = nodes.get(id);
    return n ? (n.name || n.label) : id;
  }

  function ago(sec) {
    const s = Math.max(0, Date.now() / 1000 - sec);
    if (s < 60) return Math.floor(s) + "s ago";
    if (s < 3600) return Math.floor(s / 60) + "m ago";
    return Math.floor(s / 3600) + "h ago";
  }

  function fmtDur(sec) {
    sec = Math.round(sec);
    if (sec < 60) return sec + "s";
    if (sec < 3600) return Math.floor(sec / 60) + "m" + String(sec % 60).padStart(2, "0") + "s";
    return Math.floor(sec / 3600) + "h" + String(Math.floor((sec % 3600) / 60)).padStart(2, "0") + "m";
  }

  // Text only: call details come from transcripts, so they are never parsed as markup.
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function button(label, onClick) {
    const b = el("button", "", label);
    b.type = "button";
    b.addEventListener("click", onClick);
    return b;
  }

  // A window with a title bar that folds the body away.
  function foldWindow(title, cls, isOpen, onToggle) {
    const win = el("section", "fold " + cls);
    const bar = el("button", "fold-bar");
    bar.type = "button";
    const caret = el("span", "fold-caret", isOpen ? "▾" : "▸");
    bar.append(caret, el("span", "fold-title", title));
    const body = el("div", "fold-body");
    body.hidden = !isOpen;
    bar.setAttribute("aria-expanded", String(isOpen));
    bar.addEventListener("click", () => {
      const open = body.hidden;
      body.hidden = !open;
      caret.textContent = open ? "▾" : "▸";
      bar.setAttribute("aria-expanded", String(open));
      onToggle(open);
    });
    win.append(bar, body);
    return { win, body, title: bar.querySelector(".fold-title") };
  }

  function renderFlow(edge, data) {
    const src = nodes.get(edge.src);
    const head = el("div", "flow-head");
    head.append(el("div", "flow-title", `${labelOf(edge.src)} → ${labelOf(edge.dst)}`),
                el("div", "flow-kind", `${edge.kind} · ${edge.count} total`));
    const actions = el("div", "flow-actions");
    if (src && src.jobId) {
      actions.append(button("Open agent", () => onOpen(src.jobId)),
                     button("Watch live", () => onWatch(src.jobId, src.name || src.label)));
    }
    actions.append(button("Center", () => centerNode(nodes.get(edge.dst) || src)));
    actions.append(button("Close", closeFlow));
    head.append(actions);

    const edgeEvents = data.edge || [];
    const maxMs = Math.max(1, ...edgeEvents.map(c => c.ms || 0));
    const rows = [...edgeEvents].reverse().map(c => {
      const row = el("li", "flow-row" + (c.ms == null ? " running" : ""));
      row.append(el("div", "flow-when", ago(c.at)),
                 el("div", "flow-tool", c.tool),
                 el("div", "flow-detail", c.detail || "(no detail)"));
      const bar = el("div", "flow-bar");
      const fill = el("div", "flow-fill");
      fill.style.width = c.ms == null ? "100%" : Math.max(4, Math.round((c.ms / maxMs) * 100)) + "%";
      bar.append(fill);
      row.append(bar, el("div", "flow-ms", c.ms == null ? "running" : (c.ms / 1000).toFixed(1) + "s"));
      return row;
    });
    const list = el("ul", "flow-list");
    list.replaceChildren(...(rows.length ? rows : [el("li", "flow-empty", "no calls on this line in the last 6 hours")]));

    panel.replaceChildren(head, renderLanes(edge, data.agent || []), list);
  }

  // Lanes: one row per thing this agent touched in the last 30 minutes, calls as blocks on a shared time axis.
  function renderLanes(edge, agentEvents) {
    const now = Date.now() / 1000;
    const t0 = now - LANE_WINDOW_S;
    const recent = agentEvents.filter(c => (c.ms == null ? now : c.at + c.ms / 1000) >= t0);
    const lanes = new Map();
    for (const c of recent) {
      if (!lanes.has(c.dst)) lanes.set(c.dst, { dst: c.dst, kind: c.kind, latest: 0, calls: [] });
      const lane = lanes.get(c.dst);
      lane.calls.push(c);
      lane.latest = Math.max(lane.latest, c.at);
    }
    const ordered = [...lanes.values()].sort((a, b) => b.latest - a.latest).slice(0, LANES_MAX);

    const fold = foldWindow(`Lanes · last ${LANE_WINDOW_S / 60} min · ${ordered.length} in use`, "lanes", lanesOpen,
      open => { lanesOpen = open; });
    if (!ordered.length) {
      fold.body.append(el("div", "flow-empty", "nothing called in the last 30 minutes"));
      return fold.win;
    }
    const span = LANE_WINDOW_S;
    for (const lane of ordered) {
      const row = el("div", "lane" + (lane.dst === edge.dst ? " lane-on" : ""));
      row.append(el("div", "lane-name", labelOf(lane.dst)));
      const track = el("div", "lane-track");
      for (const c of lane.calls) {
        const start = Math.max(0, Math.min(1, (c.at - t0) / span));
        const end = Math.max(start, Math.min(1, ((c.ms == null ? now : c.at + c.ms / 1000) - t0) / span));
        const block = el("div", "lane-block" + (c.ms == null ? " running" : ""));
        block.style.left = (start * 100).toFixed(2) + "%";
        block.style.width = Math.max(0.6, (end - start) * 100).toFixed(2) + "%";
        block.style.background = colors["edge_" + c.kind] || colors.accent;
        block.setAttribute("title", `${c.tool}${c.detail ? " · " + c.detail : ""}`);
        track.append(block);
      }
      row.append(track);
      fold.body.append(row);
    }
    const axis = el("div", "lane-axis");
    axis.append(el("span", "", "−30m"), el("span", "", "−15m"), el("span", "", "now"));
    fold.body.append(axis);
    return fold.win;
  }

  // ---- Waits window: how much of each agent's time went to waiting, and one suggestion.
  async function pollWaits() {
    if (!active || !waitsPanel) return;
    try {
      const res = await fetch("/api/waits", { cache: "no-store" });
      if (res.ok) renderWaits(await res.json());
    } catch (err) {
      /* server down: keep the last list */
    }
  }

  function renderWaits(data) {
    const jobs = (data.jobs || []).filter(j => j.waiting > 0 || j.working > 0).slice(0, 6);
    waitsPanel.title.textContent =`Waits · ${jobs.length} agent${jobs.length === 1 ? "" : "s"}`;
    const rows = jobs.map(j => {
      const row = el("div", "wait-row");
      row.append(el("div", "wait-name", j.name));
      const bar = el("div", "wait-bar");
      const fill = el("div", "wait-fill");
      fill.style.width = Math.round(j.share * 100) + "%";
      bar.append(fill);
      row.append(bar);
      row.append(el("div", "wait-stat", `${Math.round(j.share * 100)}% waiting · ${fmtDur(j.waiting)} waiting · ${fmtDur(j.working)} working`));
      if (j.longest) row.append(el("div", "wait-longest", `longest wait: ${j.longest.state === "blocked" ? "needs you" : "idle"} ${fmtDur(j.longest.seconds)}`));
      if (j.suggestion) row.append(el("div", "wait-tip", j.suggestion));
      row.addEventListener("click", () => onOpen(j.jobId));
      return row;
    });
    waitsPanel.body.replaceChildren(...(rows.length ? rows : [el("div", "flow-empty", "no agent history yet")]));
  }

  // ---- Ships window: the newest commits, pushes and PRs. Text only; a link only for a checked PR URL.
  function renderShips(list) {
    if (!shipsPanel) return;
    const shown = list.slice(0, SHIPS_SHOWN);
    shipsPanel.win.hidden = !shown.length;
    shipsPanel.title.textContent = `Ships · ${shown.length}`;
    // Rebuild only when the rows change, so a focused row keeps focus; otherwise just age the times.
    const key = shown.map(s => `${s.id}|${s.ok}|${agentNames.get(s.agent) || ""}`).join("\n");
    if (key === shipsKey) {
      for (const w of shipWhen) w.cell.textContent = ago(w.at);
      return;
    }
    shipsKey = key;
    shipWhen = [];
    const rows = shown.map(ship => {
      const row = el("li", "ship-row" + (ship.ok ? "" : " failed"));
      const when = el("span", "ship-when", ago(ship.at || 0));
      shipWhen.push({ cell: when, at: ship.at || 0 });
      const full = String(agentNames.get(ship.agent) || ship.agent || "");
      const who = el("span", "ship-agent", full.slice(0, 4));
      who.title = full;
      const branch = el("span", "ship-branch", ship.branch || "");
      if (ship.branch) branch.title = String(ship.branch);
      row.append(when, who, el("span", "ship-step", ship.step === "pr" ? "PR" : String(ship.step || "")), branch);
      const pr = ship.step === "pr" && typeof ship.url === "string" ? ship.url.match(PR_URL) : null;
      if (!ship.ok) row.append(el("span", "ship-failed", "failed"));
      else if (pr) {
        const link = el("a", "ship-link", `${pr[1]}/${pr[2]}#${pr[3]}`);
        link.href = pr[0];
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.addEventListener("click", e => e.stopPropagation());   // following the link is not a replay
        row.append(link);
      }
      if (ship.ok && (ship.step === "push" || ship.step === "pr")) {   // only these ever beam
        row.classList.add("replay");
        row.tabIndex = 0;
        row.setAttribute("role", "button");
        row.setAttribute("aria-label", `Replay the ${ship.step} beam of ${full}${ship.branch ? " on " + ship.branch : ""}`);
        row.addEventListener("click", () => fireShip(ship));
        row.addEventListener("keydown", e => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fireShip(ship); }
        });
      }
      return row;
    });
    const listEl = el("ul", "ship-list");
    listEl.append(...rows);
    shipsPanel.body.replaceChildren(listEl);
  }

  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && (selectedKey || selectedAgent || selectedItems.size)) closeFlow();
  });

  window.PlaneView = {
    // Run the simulation by hand (a hidden tab gets no animation frames), then draw once.
    _settle(frames) {
      let now = performance.now();
      syncJevKeep(now);
      for (let i = 0; i < frames; i++) step(now += 16);
      draw(now);
      updateJevLine(now);
    },
    _labels() { return clusterLabels.map(l => ({ ...l })); },
    // For other page modules. The one agent on the plane whose session id starts with this text (8 to 64
    // characters), or null when none or more than one does. "codex:<uuid>" and "sub:agent-<hex>" match on the
    // part after the prefix.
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
    init(options) {
      onOpen = options.onOpen || onOpen;
      onWatch = options.onWatch || onWatch;
      onStats = options.onStats || onStats;
      panel = el("aside", "");
      panel.id = "flow-panel";
      panel.hidden = true;
      wrap.append(panel);
      waitsPanel = foldWindow("Waits", "waits", waitsOpen, open => { waitsOpen = open; });
      waitsPanel.win.id = "waits-panel";
      wrap.append(waitsPanel.win);
      closedPanel = foldWindow("Closed", "closed", closedOpen, open => {
        closedOpen = open;
        try { localStorage.setItem("plane-closed-open", open ? "1" : "0"); } catch (e) { /* storage blocked */ }
      });
      closedPanel.win.id = "closed-panel";
      closedPanel.win.hidden = true;
      wrap.append(closedPanel.win);
      shipsPanel = foldWindow("Ships", "ships", shipsOpen, open => {
        shipsOpen = open;
        try { localStorage.setItem(SHIPS_KEY, open ? "1" : "0"); } catch (e) { /* storage blocked */ }
      });
      shipsPanel.win.id = "ships-panel";
      shipsPanel.win.hidden = true;   // shown once there is a ship to list
      wrap.append(shipsPanel.win);
      jevLineEl = el("div", "");
      jevLineEl.id = "jev-line";
      jevLineEl.setAttribute("role", "status");
      jevLineEl.hidden = true;        // shown while a Jev cue is
      wrap.append(jevLineEl);
      initFilterBar();
      readColors();
      resize();
      window.addEventListener("resize", resize);
      new MutationObserver(() => readColors()).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      setInterval(poll, POLL_MS);
      setInterval(pollWaits, WAITS_MS);
      requestAnimationFrame(loop);
    },
    setActive(on) {
      active = on;
      if (on) { resize(); poll(); pollWaits(); }
    },
  };
})();
