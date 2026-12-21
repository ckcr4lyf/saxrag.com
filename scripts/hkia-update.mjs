#!/usr/bin/env node
// Archive HKIA departures/arrivals and build the files behind /utils/hkia_gate.html.
//
// HKIA's API only serves D-91..D+14, so this keeps our own record on R2:
//   hkia/raw/YYYY/MM/YYYY-MM-DD-{dep,arr}.json.gz   HKIA's response as received, gzipped
//   hkia/recent-{dep,arr}.json                       last 90 days, one compact row per flight
//
// Each run: the last 3 days (still settling: late departures, status fixes) are
// re-fetched from HKIA and overwritten. Older days are read back from R2, and any
// missing one that HKIA still serves is fetched and archived, so the first run is
// the backfill and a run after an outage fills the gap.
//
// Usage:
//   node scripts/hkia-update.mjs            # build static/utils/hkia-{dep,arr}.local.json only
//   node scripts/hkia-update.mjs --upload   # ...and upload raw days + recent files to R2
// Uploads use curl with R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY / R2_ENDPOINT when
// set (CI), else the local rclone remote "r2demo".

import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { gzipSync, gunzipSync } from "node:zlib";

const API = "https://www.hongkongairport.com/flightinfo-rest/rest/flights/past";
const BUCKET = "assets";
const RCLONE_REMOTE = "r2demo";
const HISTORY_DAYS = 90; // days in the recent files, ending yesterday
const OLDEST = 91;       // HKIA serves back to D-91
const SETTLING = 3;      // days always re-fetched
const UPLOAD = process.argv.includes("--upload");
const DAY = 864e5;

const DIRS = {
  dep: {
    arrival: false,
    cols: ["date", "time", "flights", "dest", "terminal", "aisle", "gate", "delay"],
    row: (date, f, delay) => [date, f.time, f.flight.map((n) => n.no), f.destination, f.terminal, f.aisle, f.gate, delay],
  },
  arr: {
    arrival: true,
    cols: ["date", "time", "flights", "origin", "terminal", "hall", "belt", "stand", "delay"],
    row: (date, f, delay) => [date, f.time, f.flight.map((n) => n.no), f.origin, f.terminal, f.hall, f.baggage, f.stand, delay],
  },
};

// Hong Kong dates, as YYYY-MM-DD.
const hkToday = Date.parse(new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10));
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const daysAgo = (n) => iso(hkToday - n * DAY);
const rawKey = (date, dir) => `hkia/raw/${date.slice(0, 4)}/${date.slice(5, 7)}/${date}-${dir}.json.gz`;

// Minutes late (negative = early) from "Dep 00:10", "At gate 23:36 (16/12/2026)";
// "C" for cancelled; null for anything else.
function delayOf(date, time, status) {
  if (status === "Cancelled") return "C";
  const m = /^(?:Dep|At gate) (\d\d):(\d\d)(?: \((\d\d)\/(\d\d)\/(\d{4})\))?$/.exec(status ?? "");
  if (!m) return null;
  const [sh, sm] = time.split(":").map(Number);
  const actualDay = m[3] ? Date.UTC(+m[5], +m[4] - 1, +m[3]) : Date.parse(date);
  return Math.round((actualDay - Date.parse(date)) / 6e4) + (+m[1] * 60 + +m[2]) - (sh * 60 + sm);
}

async function fetchRetry(url, init, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, init);
      if (res.ok || res.status === 404 || res.status === 400 || i === tries) return res;
    } catch (e) {
      if (i === tries) throw e;
    }
    await new Promise((r) => setTimeout(r, 1000 * i));
  }
}

async function fromHkia(date, dir) {
  const url = `${API}?date=${date}&arrival=${DIRS[dir].arrival}&lang=en&cargo=false`;
  const res = await fetchRetry(url, { headers: { Accept: "application/json" } });
  const body = await res.text();
  if (!res.ok) throw new Error(`HKIA ${date} ${dir}: HTTP ${res.status} ${body.slice(0, 160)}`);
  JSON.parse(body); // refuse to archive anything that isn't JSON
  return body;
}

// Read and write R2 through its S3 API rather than the public URL: Cloudflare
// caches responses there, including the 404 for a day not archived yet.
function r2(args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(args[0], args.slice(1), { stdio: ["pipe", "pipe", "inherit"] });
    const out = [];
    child.stdout.on("data", (c) => out.push(c));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, body: Buffer.concat(out) }));
    child.stdin.end(input ?? "");
  });
}

const s3 = (method, key, extra = []) => {
  const env = process.env;
  return ["curl", "-sS", "-X", method, "--aws-sigv4", "aws:amz:auto:s3",
    "--user", `${env.R2_ACCESS_KEY_ID}:${env.R2_SECRET_ACCESS_KEY}`, ...extra, `${env.R2_ENDPOINT}/${BUCKET}/${key}`];
};
const viaCurl = Boolean(process.env.R2_ACCESS_KEY_ID);

// The archived day, or null if it isn't there yet.
async function fromArchive(date, dir) {
  const key = rawKey(date, dir);
  const { code, body } = await r2(viaCurl
    ? s3("GET", key, ["--fail"]) // a missing object is a 404, so exit 22
    : ["rclone", "cat", `${RCLONE_REMOTE}:${BUCKET}/${key}`]); // a missing object prints nothing
  if (!body.length) return null;
  if (code !== 0) throw new Error(`R2 read ${key}: exit ${code}`);
  return gunzipSync(body).toString("utf8");
}

async function upload(key, body, contentType, cacheControl) {
  const headers = [`Content-Type: ${contentType}`, `Cache-Control: ${cacheControl}`];
  const { code } = await r2(viaCurl
    ? s3("PUT", key, ["--fail-with-body", "-o", "/dev/null", ...headers.flatMap((h) => ["-H", h]), "--data-binary", "@-"])
    : ["rclone", "rcat", "-q", `${RCLONE_REMOTE}:${BUCKET}/${key}`, ...headers.flatMap((h) => ["--header-upload", h])], body);
  if (code !== 0) throw new Error(`upload ${key} failed (exit ${code})`);
}

// Run fn over items, a few at a time, to stay polite to HKIA.
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

const dates = Array.from({ length: OLDEST }, (_, i) => daysAgo(OLDEST - i)); // oldest first
const jobs = dates.flatMap((date) => Object.keys(DIRS).map((dir) => ({ date, dir })));
const stats = { hkia: 0, archive: 0, missing: [] };

const days = await pool(jobs, 4, async ({ date, dir }) => {
  const settling = Date.parse(date) >= hkToday - SETTLING * DAY;
  let body = settling ? null : await fromArchive(date, dir);
  if (body != null) { stats.archive++; return { date, dir, body }; }
  try {
    body = await fromHkia(date, dir);
  } catch (e) {
    stats.missing.push(`${date} ${dir}`);
    console.warn(e.message);
    return { date, dir, body: null };
  }
  stats.hkia++;
  if (UPLOAD) await upload(rawKey(date, dir), gzipSync(body, { level: 9 }), "application/gzip", "public, max-age=3600");
  return { date, dir, body };
});

const firstRecent = daysAgo(HISTORY_DAYS);
for (const [dir, spec] of Object.entries(DIRS)) {
  const rows = [];
  for (const d of days) {
    if (d.dir !== dir || !d.body || d.date < firstRecent) continue;
    // A response can carry neighbouring days too; keep only the requested one.
    for (const block of JSON.parse(d.body)) {
      if (block.date !== d.date) continue;
      for (const f of block.list) rows.push(spec.row(d.date, f, delayOf(d.date, f.time, f.status)));
    }
  }
  const out = { v: 1, fetched: new Date().toISOString(), from: firstRecent, to: daysAgo(1), cols: spec.cols, rows };
  const json = JSON.stringify(out);
  await writeFile(new URL(`../static/utils/hkia-${dir}.local.json`, import.meta.url), json + "\n");
  if (UPLOAD) await upload(`hkia/recent-${dir}.json`, json, "application/json", "public, max-age=300");
  console.log(`${dir}: ${rows.length} flights, ${out.from} to ${out.to}, ${(json.length / 1024).toFixed(0)}K`);
}

console.log(`days from HKIA: ${stats.hkia}, from archive: ${stats.archive}` +
  (stats.missing.length ? `, unavailable: ${stats.missing.join(", ")}` : "") + (UPLOAD ? " (uploaded)" : " (not uploaded)"));
