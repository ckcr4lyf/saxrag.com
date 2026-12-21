#!/usr/bin/env node
// Refresh the data behind /utils/hko.html. This is the only thing that talks
// to the HKO API; the page itself just loads the one JSON file this writes.
//
// Usage:
//   node scripts/hko-update.mjs            # write static/utils/hko.local.json (local dev)
//   node scripts/hko-update.mjs --upload   # ...and upload it to R2 (assets.saxrag.com/hko/daily.json)
//
// File format (v1). One entry per day from `start`, all arrays the same length;
// temperatures are integers in tenths of a degree, null = no reading.
//   h, l  daily high / low, each stored as the change from the previous non-null
//         value in the same array (the first non-null value is a change from 0)
//   r     daily mean minus Math.round((high + low) / 2), null when there is no mean
//   o     { dayIndex: meanTenths } for the rare day with a mean but no high or low
//   provisionalFrom  first date taken from the daily RYES report (high/low only,
//         no mean) because HKO hasn't published the month's climate data yet

import { spawnSync } from "node:child_process";
import { writeFile } from "node:fs/promises";

const API = "https://data.weather.gov.hk/weatherAPI/opendata/opendata.php";
const TYPES = ["CLMTEMP", "CLMMAXT", "CLMMINT"]; // mean, high, low
const OUT = new URL("../static/utils/hko.local.json", import.meta.url);
const R2_DEST = "r2demo:assets/hko/daily.json";
const DAY = 864e5;
const MAX_RYES_DAYS = 62; // don't hammer RYES if the climate series stalls

async function getJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.json();
}

const tenths = (v) => (v == null || v === "" || v === "***" ? null : Math.round(Number(v) * 10));
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const ymd = (t) => iso(t).replaceAll("-", "");

// Every day on record: omitting `year` returns the full series in one call.
const byDay = new Map(); // epoch ms -> [mean, high, low]
const sets = await Promise.all(TYPES.map((t) => getJSON(`${API}?dataType=${t}&rformat=json&station=HKO`)));
sets.forEach(({ data }, i) => {
  for (const [y, m, d, v] of data) {
    const t = Date.UTC(+y, +m - 1, +d);
    // The series lists dates that don't exist (29 Feb 1900); Date.UTC rolls them over.
    if (new Date(t).getUTCDate() !== +d) continue;
    const row = byDay.get(t) ?? [null, null, null];
    row[i] = tenths(v);
    byDay.set(t, row);
  }
});

// The climate series lands only after a month closes. Fill the days since its
// last high reading up to yesterday (Hong Kong time) from the daily RYES report.
const hkToday = Date.UTC(...(([y, m, d]) => [y, m - 1, d])(
  new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10).split("-").map(Number)));
const lastClm = Math.max(...[...byDay].filter(([, r]) => r[1] != null).map(([t]) => t));
const ryesDays = [];
for (let t = lastClm + DAY; t < hkToday && ryesDays.length < MAX_RYES_DAYS; t += DAY) ryesDays.push(t);
let provisionalFrom = null;
const ryes = await Promise.all(ryesDays.map(async (t) => {
  try {
    const j = await getJSON(`${API}?dataType=RYES&date=${ymd(t)}&lang=en&rformat=json&station=HKO`);
    return [t, tenths(j.HKOReadingsMaxTemp), tenths(j.HKOReadingsMinTemp)];
  } catch (e) {
    console.warn(`RYES ${iso(t)}: ${e.message}`);
    return [t, null, null];
  }
}));
for (const [t, h, l] of ryes) {
  if (h == null && l == null) continue;
  byDay.set(t, [null, h, l]);
  provisionalFrom ??= iso(t);
}

// Pack.
const start = Math.min(...byDay.keys());
const end = Math.max(...byDay.keys());
const h = [], l = [], r = [], o = {};
const prev = [0, 0];
for (let t = start, i = 0; t <= end; t += DAY, i++) {
  const [mean, hi, lo] = byDay.get(t) ?? [null, null, null];
  for (const [k, v, out] of [[0, hi, h], [1, lo, l]]) {
    if (v == null) { out.push(null); continue; }
    out.push(v - prev[k]);
    prev[k] = v;
  }
  if (mean != null && hi != null && lo != null) r.push(mean - Math.round((hi + lo) / 2));
  else {
    r.push(null);
    if (mean != null) o[i] = mean;
  }
}

const out = { v: 1, station: "HKO", fetched: iso(hkToday), start: iso(start), provisionalFrom, h, l, r, o };
await writeFile(OUT, JSON.stringify(out) + "\n");
console.log(`${iso(start)} to ${iso(end)} (${h.length} days)` +
  (provisionalFrom ? `, provisional from ${provisionalFrom}` : "") +
  `, ${Object.keys(o).length} orphan means → ${OUT.pathname}`);

if (process.argv.includes("--upload")) {
  // Short cache so a fresh upload shows up within minutes, not R2's 4h default.
  const res = spawnSync("rclone", [
    "copyto", OUT.pathname, R2_DEST,
    "--header-upload", "Content-Type: application/json",
    "--header-upload", "Cache-Control: public, max-age=300",
  ], { stdio: "inherit" });
  if (res.status !== 0) process.exit(res.status ?? 1);
  console.log(`Uploaded to ${R2_DEST}`);
}
