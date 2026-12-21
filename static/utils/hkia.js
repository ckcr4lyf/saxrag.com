// HKG Gate Checker. Reads the 90-day files that scripts/hkia-update.mjs builds
// (production: R2; anywhere else, e.g. zola serve: the local copies), plus one
// live request for today through the CORS proxy.

const PROD = /(^|\.)saxrag\.com$/.test(location.hostname);
const DATA_URL = (dir) => PROD
  ? `https://assets.saxrag.com/hkia/recent-${dir}.json`
  : `/utils/hkia-${dir}.local.json`;
const LIVE_API = "https://www.hongkongairport.com/flightinfo-rest/rest/flights/past";
const ON_TIME = 15; // minutes
const SVGNS = "http://www.w3.org/2000/svg";
const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const DIRS = {
  dep: { noun: "departures", place: "dest", placeWord: "to", spot: "gate", spotLabel: "Gate", extra: "aisle", extraLabel: "Check-in aisle", liveFlag: false },
  arr: { noun: "arrivals", place: "origin", placeWord: "from", spot: "stand", spotLabel: "Stand", extra: "belt", extraLabel: "Baggage belt", liveFlag: true },
};

const state = { dir: "dep", data: {}, live: {} };
const $ = (id) => document.getElementById(id);
const norm = (s) => String(s ?? "").toUpperCase().replace(/\s+/g, "");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const hkToday = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const median = (xs) => { if (!xs.length) return null; const s = xs.slice().sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mode = (xs) => { const c = new Map(); for (const x of xs) if (x) c.set(x, (c.get(x) ?? 0) + 1); return [...c].sort((a, b) => b[1] - a[1]); };
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const dowOf = (date) => (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
const fmtDate = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

const signed = (m) => `${m > 0 ? "+" : m < 0 ? "−" : "±"}${Math.abs(m)}`;

function fmtDelay(d) {
  if (d === "C") return `<span class="bad">Cancelled</span>`;
  if (d == null) return `<span class="muted">—</span>`;
  const cls = d <= ON_TIME ? "ok" : d <= 60 ? "late" : "bad";
  return `<span class="${cls}">${signed(d)} min</span>`;
}
function actualTime(time, d) {
  if (typeof d !== "number") return "";
  const [h, m] = time.split(":").map(Number);
  const t = h * 60 + m + d, day = Math.floor(t / 1440), mm = ((t % 1440) + 1440) % 1440;
  return `${String(Math.floor(mm / 60)).padStart(2, "0")}:${String(mm % 60).padStart(2, "0")}${day > 0 ? "<sup>+1</sup>" : day < 0 ? "<sup>−1</sup>" : ""}`;
}

// Same rule as the update script: minutes late from "Dep 00:10" / "At gate 23:36 (16/12/2026)".
function delayOf(date, time, status) {
  if (status === "Cancelled") return "C";
  const m = /^(?:Dep|At gate) (\d\d):(\d\d)(?: \((\d\d)\/(\d\d)\/(\d{4})\))?$/.exec(status ?? "");
  if (!m) return null;
  const [sh, sm] = time.split(":").map(Number);
  const actualDay = m[3] ? Date.UTC(+m[5], +m[4] - 1, +m[3]) : Date.parse(date);
  return Math.round((actualDay - Date.parse(date)) / 6e4) + (+m[1] * 60 + +m[2]) - (sh * 60 + sm);
}

/* ---------- Gate locations ----------
   From HKIA's official airport map (hongkongairport.com/en/map), 21 Dec 2026: each gate's building,
   level and coordinates. Per gate: [area (T = Terminal 1, S = T1 Satellite Concourse, M = T1 Midfield
   Concourse), level, lat, lng, straight-line metres from the nearer departures immigration hall]. */
const GATES = {
  "1":["T",6,22.313612,113.934784,85],"2":["T",6,22.312995,113.935013,155],"3":["T",6,22.312386,113.93524,226],
  "4":["T",6,22.312233,113.935382,245],"5":["T",6,22.316506,113.933715,60],"6":["T",6,22.317327,113.933415,152],
  "7":["T",6,22.317942,113.933185,223],"8":["T",6,22.318151,113.933256,241],"9":["T",6,22.318206,113.933421,241],
  "10":["T",6,22.314947,113.932912,185],"11":["T",6,22.314578,113.933034,185],
  "12":["T",6,22.314814,113.932487,227],"13":["S",5,22.317588,113.930499,409],
  "14":["S",5,22.317231,113.930633,382],"15":["S",5,22.31687,113.930769,357],
  "16":["S",5,22.316712,113.930378,394],"17":["S",5,22.316637,113.93014,417],
  "18":["S",5,22.316624,113.930095,421],"19":["S",5,22.316886,113.929961,439],
  "20":["S",5,22.317246,113.929829,461],"21":["S",5,22.317609,113.929696,487],
  "23":["T",6,22.314289,113.932129,277],"24":["T",6,22.314601,113.931826,295],
  "25":["T",6,22.314077,113.931464,347],"26":["T",6,22.31439,113.931167,364],
  "27":["T",6,22.313863,113.930804,417],"28":["T",6,22.314176,113.930502,435],
  "29":["T",6,22.313575,113.929895,515],"30":["T",6,22.313937,113.92976,515],
  "31":["T",6,22.313364,113.929233,586],"32":["T",6,22.313727,113.929099,586],
  "33":["T",6,22.313149,113.928573,657],"34":["T",6,22.313517,113.928438,657],
  "35":["T",6,22.312937,113.927911,729],"36":["T",6,22.313303,113.927782,728],
  "40":["T",6,22.312071,113.926818,863],"41":["T",6,22.311693,113.927086,850],
  "42":["T",6,22.31145,113.926493,917],"43":["T",6,22.311073,113.926765,907],
  "44":["T",6,22.310829,113.92617,974],"45":["T",6,22.310457,113.926439,967],
  "46":["T",6,22.310211,113.925845,1033],"47":["T",6,22.309838,113.926111,1029],
  "48":["T",6,22.309586,113.925519,1096],"49":["T",6,22.309531,113.92585,1069],
  "50":["T",6,22.309474,113.925685,1087],"60":["T",6,22.313765,113.926413,839],
  "61":["T",6,22.313567,113.925896,897],"62":["T",6,22.314105,113.925661,903],
  "63":["T",6,22.313857,113.925257,950],"64":["T",6,22.314471,113.924863,974],
  "65":["T",6,22.314155,113.924591,1008],"66":["T",6,22.314806,113.924108,1044],
  "67":["T",6,22.314423,113.924009,1061],"68":["T",6,22.315026,113.923495,1104],
  "69":["T",6,22.314717,113.923369,1121],"70":["T",6,22.314914,113.923166,1139],
  "71":["T",6,22.314733,113.923221,1136],"201":["M",6,22.312781,113.916976,1806],
  "202":["M",6,22.31297,113.916478,1852],"203":["M",6,22.312274,113.917163,1800],
  "204":["M",6,22.312664,113.916591,1848],"205":["M",6,22.311657,113.917391,1795],
  "206":["M",6,22.312152,113.91678,1842],"207":["M",6,22.311043,113.917617,1793],
  "208":["M",6,22.311535,113.917007,1837],"209":["M",6,22.310635,113.917768,1794],
  "210":["M",6,22.310921,113.917234,1835],"211":["M",6,22.309407,113.918223,1795],
  "212":["M",6,22.30918,113.917875,1837],"213":["M",6,22.308997,113.918374,1795],
  "214":["M",6,22.308566,113.918102,1838],"215":["M",6,22.308381,113.918602,1797],
  "216":["M",6,22.30795,113.918329,1841],"217":["M",6,22.307769,113.918827,1802],
  "218":["M",6,22.307335,113.918555,1848],"219":["M",6,22.307355,113.91898,1807],
  "227":["M",4,22.310342,113.917558,1825],"228":["M",4,22.31062,113.917743,1797],
  "229":["M",4,22.31052,113.917781,1797],"230":["M",4,22.310416,113.917817,1797],
  "511":["T",4,22.315469,113.933483,102],"512":["T",4,22.315539,113.933575,90],
  "513":["T",4,22.315748,113.93369,65],"514":["T",4,22.315817,113.933728,57],
  "515":["T",4,22.316007,113.933876,33],"520":["T",4,22.314501,113.933893,97],
  "521":["T",4,22.314465,113.933968,89],"522":["T",4,22.314371,113.934181,66],
  "523":["T",4,22.314333,113.934269,57],"524":["T",4,22.314239,113.934475,39]
};
const IMMIGRATION = [[22.314378, 113.934824], [22.316146, 113.934155]]; // T1 South and North Halls, L7
const AREAS = { T: "Terminal 1", S: "T1 Satellite Concourse", M: "T1 Midfield Concourse" };

function gateInfo(g) {
  const x = GATES[g];
  if (!x) return null;
  const [code, level, lat, lng, m] = x;
  const tag = (code === "S" ? "Satellite" : code === "M" ? "Midfield" : m < 300 ? "T1 near" : m < 750 ? "T1 middle" : "T1 far") +
    (level === 4 ? " · L4" : "");
  return { gate: g, code, area: AREAS[code], level, lat, lng, m, tag };
}
const hkiaMapUrl = (g) => `https://www.hongkongairport.com/en/map/index.page#gate_${String(g).padStart(3, "0")}`;

// A departure gate as a button that opens the gate map; anything else (stands, unknown gates) as text.
function gateCell(g, withTag = true) {
  const info = state.dir === "dep" ? gateInfo(g) : null;
  if (!info) return esc(g) || "—";
  return `<button type="button" class="gate" data-gate="${esc(g)}">${esc(g)}${withTag ? `<span class="gtag">${info.tag}</span>` : ""}</button>`;
}

/* ---------- Data ---------- */

async function load(dir) {
  if (state.data[dir]) return state.data[dir];
  const res = await fetch(DATA_URL(dir));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const f = await res.json();
  const ix = Object.fromEntries(f.cols.map((c, i) => [c, i]));
  const spec = DIRS[dir];
  const rows = f.rows.map((r) => ({
    date: r[ix.date], time: r[ix.time], flights: r[ix.flights], place: r[ix[spec.place]],
    terminal: r[ix.terminal], spot: r[ix[spec.spot]], extra: r[ix[spec.extra]], hall: r[ix.hall], delay: r[ix.delay],
  }));
  const byFlight = new Map(), byPlace = new Map();
  for (const r of rows) {
    for (const n of r.flights) { const k = norm(n); if (!byFlight.has(k)) byFlight.set(k, []); byFlight.get(k).push(r); }
    for (const p of r.place ?? []) { if (!byPlace.has(p)) byPlace.set(p, []); byPlace.get(p).push(r); }
  }
  // Display form of each number ("CX 888"), operating numbers first in suggestions.
  const display = new Map();
  for (const r of rows) r.flights.forEach((n, i) => { const k = norm(n); if (!display.has(k) || i === 0) display.set(k, { n, op: i === 0 }); });
  return (state.data[dir] = { meta: f, rows, byFlight, byPlace, display });
}

// Today so far, through the proxy (it only answers saxrag.com pages).
async function loadLive(dir) {
  if (state.live[dir]) return state.live[dir];
  const date = hkToday();
  const target = new URL(`${LIVE_API}?date=${date}&arrival=${DIRS[dir].liveFlag}&lang=en&cargo=false`);
  const res = await fetch(new URL(`${target.pathname}${target.search}`, "https://cors.saxrag.com/"), { headers: { "X-Real-Host": target.host } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rows = [];
  for (const block of await res.json()) {
    if (block.date !== date) continue;
    for (const f of block.list) {
      rows.push({
        date, time: f.time, flights: f.flight.map((x) => x.no), place: dir === "dep" ? f.destination : f.origin,
        terminal: f.terminal, spot: dir === "dep" ? f.gate : f.stand, extra: dir === "dep" ? f.aisle : f.baggage, hall: f.hall,
        delay: delayOf(date, f.time, f.status), status: f.status, live: true,
      });
    }
  }
  return (state.live[dir] = rows);
}

/* ---------- Search ---------- */

function setDir(dir) {
  state.dir = dir;
  for (const b of document.querySelectorAll(".seg button")) b.setAttribute("aria-pressed", String(b.dataset.dir === dir));
}

async function run(q, push = true) {
  const out = $("out");
  const dir = state.dir, spec = DIRS[dir];
  q = norm(q);
  if (push) history.replaceState(null, "", q ? `?q=${encodeURIComponent(q)}${dir === "arr" ? "&dir=arr" : ""}` : location.pathname);
  let data;
  try {
    data = await load(dir);
  } catch (e) {
    out.innerHTML = `<div class="note">Couldn't load the flight data (${esc(e.message)}).</div>`;
    return;
  }
  $("asof").textContent = `${data.meta.from} to ${data.meta.to} · ${data.rows.length.toLocaleString()} ${spec.noun}`;
  fillSuggestions(data);
  if (!q) { out.innerHTML = ""; return; }

  if (/^[A-Z]{3}$/.test(q) && data.byPlace.has(q)) return renderRoute(q, data);
  const rows = data.byFlight.get(q);
  if (!rows) {
    const other = dir === "dep" ? "arr" : "dep";
    const otherData = await load(other).catch(() => null);
    if (otherData?.byFlight.has(q) || (/^[A-Z]{3}$/.test(q) && otherData?.byPlace.has(q))) {
      out.innerHTML = `<div class="note"><b>${esc(otherData.display.get(q)?.n ?? q)}</b> has no ${spec.noun} at HKG, but it does have ${DIRS[other].noun}. ` +
        `<a href="#" id="switch">Show ${DIRS[other].noun}</a></div>`;
      $("switch").addEventListener("click", (e) => { e.preventDefault(); setDir(other); run(q); });
      return;
    }
    const near = [...data.display.keys()].filter((k) => k.startsWith(q.slice(0, 2)) && k !== q).slice(0, 8);
    out.innerHTML = `<div class="note">No ${spec.noun} found for <b>${esc(q)}</b> between ${data.meta.from} and ${data.meta.to}.` +
      (near.length ? ` Did you mean ${near.map((k) => `<a href="?q=${k}${dir === "arr" ? "&dir=arr" : ""}">${esc(data.display.get(k).n)}</a>`).join(", ")}?` : "") +
      (/^[A-Z]{3}$/.test(q) ? " If that's an airport code, it has no flights in this direction." : "") + `</div>`;
    return;
  }
  renderFlight(q, rows, data);
}

function fillSuggestions(data) {
  const dl = $("suggest");
  if (dl.dataset.dir === state.dir) return;
  dl.dataset.dir = state.dir;
  const ops = [...data.display.values()].sort((a, b) => b.op - a.op || a.n.localeCompare(b.n, "en", { numeric: true }));
  dl.innerHTML = ops.map(({ n }) => `<option value="${esc(n)}">`).join("") +
    [...data.byPlace.keys()].sort().map((p) => `<option value="${p}" label="airport">`).join("");
}

/* ---------- Flight view ---------- */

function summarise(rows) {
  const flown = rows.filter((r) => r.delay !== "C");
  const delays = flown.map((r) => r.delay).filter((d) => typeof d === "number");
  const spots = mode(flown.map((r) => r.spot));
  return {
    n: rows.length, cancelled: rows.length - flown.length,
    onTime: delays.filter((d) => d <= ON_TIME).length, timed: delays.length,
    median: median(delays), worst: delays.length ? Math.max(...delays) : null,
    spots, spotTotal: spots.reduce((a, [, c]) => a + c, 0),
    extras: mode(flown.map((r) => r.extra)), times: mode(rows.map((r) => r.time)),
  };
}

function renderFlight(q, rows, data) {
  const dir = state.dir, spec = DIRS[dir], out = $("out");
  const ops = mode(rows.map((r) => r.flights[0]));
  const opKey = norm(ops[0][0]);
  const places = mode(rows.flatMap((r) => r.place ?? []));
  const codeshares = mode(rows.flatMap((r) => r.flights.slice(1))).map(([n]) => n);
  const s = summarise(rows);
  const label = data.display.get(q).n;

  let note = "";
  if (opKey !== q) {
    note = `<p class="sub">${esc(label)} is a codeshare, operated as <a href="?q=${opKey}${dir === "arr" ? "&dir=arr" : ""}"><b>${esc(ops[0][0])}</b></a>` +
      (ops.length > 1 ? ` (and ${ops.slice(1).map(([n]) => esc(n)).join(", ")} on some days)` : "") + `.</p>`;
  }
  const also = codeshares.filter((n) => norm(n) !== q);
  const topSpot = s.spots[0], topExtra = s.extras[0], topTime = s.times[0];

  out.innerHTML = `
    <section>
      <h2>${esc(label)} · ${spec.noun} ${spec.placeWord} ${places.map(([p]) => esc(p)).join(" / ")}</h2>
      ${note}
      <p class="sub">Usually scheduled ${esc(topTime[0])}${topTime[1] < 0.8 * s.n ? " (varies)" : ""}${also.length ? ` · also sold as ${also.slice(0, 8).map(esc).join(", ")}${also.length > 8 ? "…" : ""}` : ""}</p>
    </section>
    <div class="stats">
      <div class="stat"><span class="k">Flights</span><span class="v">${s.n}</span><span class="n">${s.cancelled ? `${s.cancelled} cancelled · ` : ""}last 90 days</span></div>
      <div class="stat"><span class="k">On time</span><span class="v">${s.timed ? pct(s.onTime, s.timed) : "—"}<small>%</small></span><span class="n">within ${ON_TIME} min of schedule</span></div>
      <div class="stat"><span class="k">Typical delay</span><span class="v">${s.median == null ? "—" : signed(Math.round(s.median))}<small> min</small></span><span class="n">median${s.worst != null ? ` · worst +${s.worst} min` : ""}</span></div>
      <div class="stat"><span class="k">Usual ${spec.spot}</span><span class="v">${topSpot ? gateCell(topSpot[0], false) : "—"}</span><span class="n">${topSpot ? `${gateInfo(topSpot[0]) && dir === "dep" ? `${gateInfo(topSpot[0]).tag} · ` : ""}${pct(topSpot[1], s.spotTotal)}% of flights · ${s.spots.length} ${spec.spot}s used` : ""}</span></div>
      <div class="stat"><span class="k">${spec.extraLabel}</span><span class="v">${topExtra ? esc(topExtra[0]) : "—"}</span><span class="n">${topExtra ? `${pct(topExtra[1], s.n - s.cancelled)}% of flights` : ""}</span></div>
    </div>
    <section class="panel">
      <h3>Delay, flight by flight</h3>
      <div class="key">
        <span><i style="background:var(--ok)"></i>On time (≤ ${ON_TIME} min)</span>
        <span><i style="background:var(--late)"></i>16–60 min late</span>
        <span><i style="background:var(--bad)"></i>Over an hour / cancelled ×</span>
      </div>
      <div class="chart" id="delay-chart"></div>
    </section>
    <div class="two">
      <section class="panel"><h3>${spec.spotLabel}s used</h3><div class="bars">${bars(s.spots, s.spotTotal)}</div></section>
      <section class="panel"><h3>By day of week</h3><div class="table-wrap">${weekdayTable(rows)}</div></section>
    </div>
    <section class="panel">
      <h3>Every flight</h3>
      <p class="sub" id="live-note">Checking today's flights…</p>
      <div class="table-wrap" id="flight-table"></div>
    </section>`;

  drawDelayChart(rows, data);
  const table = (all) => { $("flight-table").innerHTML = flightTable(all); };
  table(rows);

  loadLive(dir).then((live) => {
    const today = live.filter((r) => r.flights.some((n) => norm(n) === q));
    $("live-note").textContent = today.length ? `Today's flight is shown live at the top.` : `No ${spec.noun} for ${label} today.`;
    if (today.length) table([...today, ...rows]);
  }).catch(() => {
    // The proxy only answers saxrag.com, so off production just drop the line.
    if (PROD) $("live-note").textContent = "Today's live status couldn't be loaded.";
    else $("live-note").hidden = true;
  });
}

function bars(entries, total) {
  return entries.slice(0, 8).map(([k, c]) => `<div class="r"><span>${gateCell(k)}</span>` +
    `<div class="track"><div class="fill" style="width:${pct(c, entries[0][1])}%"></div></div><span>${c} · ${pct(c, total)}%</span></div>`).join("") +
    (entries.length > 8 ? `<div class="hint">and ${entries.length - 8} more</div>` : "");
}

function weekdayTable(rows) {
  const spec = DIRS[state.dir];
  const by = DOW.map(() => []);
  for (const r of rows) by[dowOf(r.date)].push(r);
  return `<table><thead><tr><th>Day</th><th class="num">Flights</th><th class="num">On time</th><th class="num">Median</th><th>Usual ${spec.spot}</th></tr></thead><tbody>` +
    by.map((rs, i) => {
      if (!rs.length) return `<tr><td>${DOW[i]}</td><td class="num muted" colspan="4">no flights</td></tr>`;
      const s = summarise(rs);
      return `<tr><td>${DOW[i]}</td><td class="num">${s.n}</td><td class="num">${s.timed ? `${pct(s.onTime, s.timed)}%` : "—"}</td>` +
        `<td class="num">${s.median == null ? "—" : fmtDelay(Math.round(s.median))}</td><td>${s.spots[0] ? gateCell(s.spots[0][0]) : "—"}</td></tr>`;
    }).join("") + `</tbody></table>`;
}

function flightTable(rows) {
  const spec = DIRS[state.dir];
  const sorted = rows.slice().sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
  return `<table><thead><tr><th>Date</th><th>Flight</th><th>Sched</th><th>Actual</th><th class="num">Delay</th>` +
    `<th>${spec.spotLabel}</th><th>Terminal</th>${state.dir === "dep" ? "<th>Aisle</th>" : "<th>Hall</th><th>Belt</th>"}<th>${spec.place === "dest" ? "To" : "From"}</th></tr></thead><tbody>` +
    sorted.map((r) => `<tr class="${r.live ? "live" : ""}"><td>${r.live ? "<b>Today</b>" : fmtDate(r.date)}</td><td>${esc(r.flights[0])}</td><td>${esc(r.time)}</td>` +
      `<td>${r.live && typeof r.delay !== "number" ? esc(r.status || "Scheduled") : actualTime(r.time, r.delay)}</td><td class="num">${r.live && r.delay == null ? "" : fmtDelay(r.delay)}</td>` +
      `<td>${gateCell(r.spot)}</td><td>${esc(r.terminal) || "—"}</td>` +
      (state.dir === "dep" ? `<td>${esc(r.extra) || "—"}</td>` : `<td>${esc(r.hall) || "—"}</td><td>${esc(r.extra) || "—"}</td>`) +
      `<td>${esc((r.place ?? []).join(", "))}</td></tr>`).join("") + `</tbody></table>`;
}

/* ---------- Delay chart ---------- */

function el(tag, attrs = {}, parent) {
  const n = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (parent) parent.appendChild(n);
  return n;
}

function drawDelayChart(rows, data) {
  const host = $("delay-chart");
  if (!host) return;
  const W = host.clientWidth || 800, H = 240, pad = { t: 14, r: 10, b: 26, l: 44 };
  const t0 = Date.parse(data.meta.from), t1 = Date.parse(data.meta.to);
  const nums = rows.map((r) => r.delay).filter((d) => typeof d === "number");
  const cap = Math.min(240, Math.max(60, Math.ceil(Math.max(0, ...nums) / 30) * 30));
  const lo = Math.min(-15, Math.floor(Math.min(0, ...nums) / 15) * 15);
  const x = (date) => pad.l + ((Date.parse(date) - t0) / Math.max(1, t1 - t0)) * (W - pad.l - pad.r);
  const y = (v) => pad.t + ((cap - Math.min(cap, v)) / (cap - lo)) * (H - pad.t - pad.b);

  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": "Delay of each flight in minutes over the last 90 days" });
  const step = cap - lo > 150 ? 60 : 30;
  for (let v = Math.ceil(lo / step) * step; v <= cap; v += step) {
    el("line", { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), stroke: "var(--grid)" }, svg);
    el("text", { x: pad.l - 8, y: y(v) + 4, "text-anchor": "end" }, svg).textContent = v > 0 ? `+${v}` : v;
  }
  el("line", { x1: pad.l, x2: W - pad.r, y1: y(ON_TIME), y2: y(ON_TIME), stroke: "var(--ok)", "stroke-dasharray": "4 4" }, svg);
  // Month ticks.
  for (let d = new Date(t0); d <= new Date(t1); d.setUTCDate(d.getUTCDate() + 1)) {
    if (d.getUTCDate() !== 1) continue;
    const iso = d.toISOString().slice(0, 10);
    el("line", { x1: x(iso), x2: x(iso), y1: pad.t, y2: H - pad.b, stroke: "var(--grid)" }, svg);
    el("text", { x: x(iso) + 4, y: H - 8 }, svg).textContent = d.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" });
  }

  const tip = document.createElement("div");
  tip.className = "tip"; tip.hidden = true;
  const r = Math.max(2.5, Math.min(4.5, (W - pad.l - pad.r) / 90 / 2.2));
  for (const row of rows) {
    if (row.delay == null) continue;
    const cx = x(row.date);
    let mark;
    if (row.delay === "C") {
      const cy = pad.t + 4, k = r;
      mark = el("path", { d: `M${cx - k},${cy - k}L${cx + k},${cy + k}M${cx - k},${cy + k}L${cx + k},${cy - k}`, stroke: "var(--bad)", "stroke-width": 2 }, svg);
    } else {
      const color = row.delay <= ON_TIME ? "var(--ok)" : row.delay <= 60 ? "var(--late)" : "var(--bad)";
      mark = el("circle", { cx, cy: y(row.delay), r, fill: color, "fill-opacity": .85 }, svg);
      if (row.delay > cap) el("text", { x: cx, y: pad.t - 2, "text-anchor": "middle", fill: "var(--bad)" }, svg).textContent = "▲";
    }
    // Wider invisible target so small dots are easy to hover/tap.
    const hit = el("circle", { cx, cy: row.delay === "C" ? pad.t + 4 : y(row.delay), r: r + 5, fill: "transparent" }, svg);
    const show = () => {
      tip.innerHTML = `<b>${fmtDate(row.date)}</b> · ${esc(row.flights[0])}<br>Scheduled ${esc(row.time)}` +
        (typeof row.delay === "number" ? ` · actual ${actualTime(row.time, row.delay)}` : "") + `<br>${fmtDelay(row.delay)} · ${DIRS[state.dir].spot} ${esc(row.spot) || "—"}${state.dir === "dep" && gateInfo(row.spot) ? ` (${gateInfo(row.spot).tag})` : ""}`;
      tip.hidden = false;
      const bw = host.clientWidth, px = (cx / W) * bw, py = ((row.delay === "C" ? pad.t : y(row.delay)) / H) * svg.clientHeight;
      tip.style.left = `${Math.max(0, Math.min(bw - tip.offsetWidth, px + 12))}px`;
      tip.style.top = `${Math.max(0, py - tip.offsetHeight - 8)}px`;
    };
    hit.addEventListener("pointerenter", show);
    hit.addEventListener("pointerdown", show);
    hit.addEventListener("pointerleave", () => (tip.hidden = true));
    void mark;
  }
  host.replaceChildren(svg, tip);
}

/* ---------- Gate map ---------- */

// Every gate as a dot at its real position, the chosen one highlighted.
function showGate(g) {
  const info = gateInfo(g);
  if (!info) return;
  const W = 640, H = 400, pad = 28;
  const lat0 = 22.313, k = Math.cos((lat0 * Math.PI) / 180);
  const pts = Object.entries(GATES).map(([id, [code, level, lat, lng]]) => ({ id, code, level, X: lng * k, Y: -lat }));
  const imm = IMMIGRATION.map(([lat, lng]) => ({ X: lng * k, Y: -lat }));
  const all = [...pts, ...imm];
  const minX = Math.min(...all.map((p) => p.X)), maxX = Math.max(...all.map((p) => p.X));
  const minY = Math.min(...all.map((p) => p.Y)), maxY = Math.max(...all.map((p) => p.Y));
  const sc = Math.min((W - 2 * pad) / (maxX - minX), (H - 2 * pad) / (maxY - minY));
  const ox = (W - (maxX - minX) * sc) / 2, oy = (H - (maxY - minY) * sc) / 2;
  const px = (p) => [ox + (p.X - minX) * sc, oy + (p.Y - minY) * sc];

  const svg = el("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `Position of gate ${g} among all HKG gates` });
  const color = { T: "var(--bar)", S: "var(--bar)", M: "var(--bar)" };
  for (const p of pts) {
    const [x, y] = px(p);
    el("circle", { cx: x, cy: y, r: 4, fill: p.level === 4 ? "none" : color[p.code], stroke: "var(--ink-3)", "stroke-width": p.level === 4 ? 1.2 : 0 }, svg);
  }
  // Area labels at each group's centre.
  for (const [code, label] of Object.entries({ T: "Terminal 1", S: "Satellite (Sky Bridge)", M: "Midfield Concourse" })) {
    const grp = pts.filter((p) => p.code === code && p.level !== 4).map(px);
    const cx = grp.reduce((a, [x]) => a + x, 0) / grp.length;
    // Terminal 1 wraps around its own centre (the Y), so label it there; the concourses get a label above.
    const cy = code === "T" ? grp.reduce((a, [, y]) => a + y, 0) / grp.length + 30 : Math.min(...grp.map(([, y]) => y)) - 12;
    el("text", { x: cx, y: Math.max(14, cy), "text-anchor": "middle", class: "area" }, svg).textContent = label;
  }
  for (const p of imm) {
    const [x, y] = px(p);
    el("rect", { x: x - 5, y: y - 5, width: 10, height: 10, fill: "var(--ink)", rx: 2 }, svg);
  }
  const [ix, iy] = px(imm[0]);
  el("text", { x: ix - 10, y: iy + 4, "text-anchor": "end", class: "area" }, svg).textContent = "Immigration";
  const [gx, gy] = px(pts.find((p) => p.id === String(g)));
  el("circle", { cx: gx, cy: gy, r: 11, fill: "var(--accent)", "fill-opacity": .25 }, svg);
  el("circle", { cx: gx, cy: gy, r: 6, fill: "var(--accent)", stroke: "var(--surface)", "stroke-width": 2 }, svg);
  el("text", { x: gx, y: gy - 16, "text-anchor": "middle", class: "lbl" }, svg).textContent = `Gate ${g}`;

  $("gate-title").textContent = `Gate ${g}`;
  $("gate-desc").innerHTML = `${esc(info.area)}, Departures Level (L${info.level})` +
    (info.code === "S" ? ", reached over the Sky Bridge" : "") +
    `. About <b>${info.m.toLocaleString()} m</b> from departures immigration in a straight line; the walk is longer.`;
  $("gate-svg").replaceChildren(svg);
  $("gate-link").href = hkiaMapUrl(g);
  $("gate-link").textContent = `Open gate ${g} on HKIA's map ↗`;
  $("gate-dialog").showModal();
}

/* ---------- Route view ---------- */

function renderRoute(code, data) {
  const dir = state.dir, spec = DIRS[dir];
  const groups = new Map();
  for (const r of data.byPlace.get(code)) {
    const op = r.flights[0];
    if (!groups.has(op)) groups.set(op, []);
    groups.get(op).push(r);
  }
  const list = [...groups].map(([op, rows]) => ({ op, rows, s: summarise(rows) }))
    .sort((a, b) => (b.s.timed ? b.s.onTime / b.s.timed : -1) - (a.s.timed ? a.s.onTime / a.s.timed : -1) || a.s.median - b.s.median);
  $("out").innerHTML = `
    <section>
      <h2>${spec.noun[0].toUpperCase() + spec.noun.slice(1)} ${spec.placeWord} ${esc(code)}</h2>
      <p class="sub">${list.length} flight numbers over the last 90 days, most punctual first. Flights with few operations can rank high by luck, so check the count.</p>
    </section>
    <section class="panel"><div class="table-wrap"><table>
      <thead><tr><th>Flight</th><th>Usual time</th><th class="num">Flights</th><th class="num">On time</th><th class="num">Median delay</th><th>Usual ${spec.spot}</th></tr></thead>
      <tbody>${list.map(({ op, s }) => `<tr class="click" data-q="${esc(norm(op))}"><td><a href="?q=${esc(norm(op))}${dir === "arr" ? "&dir=arr" : ""}">${esc(op)}</a></td>` +
        `<td>${esc(s.times[0][0])}</td><td class="num">${s.n}${s.cancelled ? ` <span class="muted">(${s.cancelled} cx)</span>` : ""}</td>` +
        `<td class="num">${s.timed ? `${pct(s.onTime, s.timed)}%` : "—"}</td><td class="num">${s.median == null ? "—" : fmtDelay(Math.round(s.median))}</td>` +
        `<td>${s.spots[0] ? gateCell(s.spots[0][0]) : "—"}</td></tr>`).join("")}</tbody>
    </table></div></section>`;
  for (const tr of document.querySelectorAll("tr.click")) {
    tr.addEventListener("click", (e) => { if (e.target.closest("a, button.gate")) return; $("q").value = tr.dataset.q; run(tr.dataset.q); });
  }
}

/* ---------- Wiring ---------- */

function init() {
  const params = new URLSearchParams(location.search);
  setDir(params.get("dir") === "arr" ? "arr" : "dep");
  const q = params.get("q") ?? "";
  $("q").value = q;
  $("form").addEventListener("submit", (e) => { e.preventDefault(); run($("q").value); });
  $("out").addEventListener("click", (e) => {
    const b = e.target.closest("button.gate");
    if (b) { e.stopPropagation(); showGate(b.dataset.gate); }
  });
  $("gate-close").addEventListener("click", () => $("gate-dialog").close());
  $("gate-dialog").addEventListener("click", (e) => { if (e.target === $("gate-dialog")) $("gate-dialog").close(); });
  for (const b of document.querySelectorAll(".seg button")) {
    b.addEventListener("click", () => { if (b.dataset.dir === state.dir) return; setDir(b.dataset.dir); run($("q").value); });
  }
  $("examples").innerHTML = "Try " + ["CX 888", "UO 700", "NRT"].map((x) => `<button type="button">${x}</button>`).join(", ");
  for (const b of $("examples").querySelectorAll("button")) b.addEventListener("click", () => { $("q").value = b.textContent; run(b.textContent); });

  let w = 0;
  new ResizeObserver(() => {
    const nw = document.querySelector(".page").clientWidth;
    if (nw === w) return;
    w = nw;
    const q = norm($("q").value), data = state.data[state.dir];
    const rows = data?.byFlight.get(q);
    if (rows && $("delay-chart")) drawDelayChart(rows, data);
  }).observe(document.querySelector(".page"));

  run(q, false);
}
init();
