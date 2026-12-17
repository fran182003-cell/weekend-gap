// Verifies the recorded data. Exits 1 on any problem.
//
//   npm run verify-snapshot                  every data/snapshot/<date>/
//   npm run verify-snapshot -- <dir> [...]   only the given snapshot directories
//
// For each directory:
//   1. sha256 and size of every body against manifest.json (gzip bodies are hashed after decompressing);
//   2. size on disk under the 20 MB budget and no body file missing from the manifest (snapshot directories only);
//   3. windows.json (5-minute weekend windows): for every ticker and weekend, the stored pools are ranks 1..k with no
//      gap and measuring them with the gap engine gives the measured pool and status the index says;
//   4. trades.json (observed cost, B1): every window's spreads, costs and statuses follow from its VWAPs and counts,
//      bucket counts add up, every page has a sha256 and no raw cursor; each pool fee matches its stored pool body;
//      the measured pool of each entry is the one windows.json measured;
//   5. Solana RPC mint entries carry their parsed Token-2022 extensions;
//   6. no stored body (decompressed), manifest or index contains the API key (when .env has it) or its header /
//      variable name.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import { weekendFor } from "../lib/gap/calendar";
import { loadSnapshot, verifyAll, type Snapshot, type VerifyReport } from "../lib/data/snapshot";
import { WINDOW_INDEX_FILE, checkWindowEntry, recordedWindowSeries, type WindowIndex } from "../lib/data/windows";
import { TRADES_INDEX_FILE, checkCostWindow, poolFeeOf, type TradesIndex } from "../lib/data/trades";

const MAX_SNAPSHOT_MB = 20;

try {
  // Only to compare stored bodies against the key value (never printed). CI has no .env and checks the names only.
  process.loadEnvFile(".env");
} catch {
  // No .env.
}
const SECRET_NEEDLES = ["COINGECKO_PRO_API_KEY", "x-cg-pro-api-key", "x-cg-demo-api-key"];
const secretKey = process.env.COINGECKO_PRO_API_KEY?.trim();
if (secretKey && secretKey.length >= 8) SECRET_NEEDLES.push(secretKey);
const needleName = (i: number) => (i < 3 ? SECRET_NEEDLES[i] : "the API key value");

function dirBytes(dir: string): number {
  let total = 0;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    total += st.isDirectory() ? dirBytes(p) : st.size;
  }
  return total;
}

/** Checks beyond the hashes for a format-1 snapshot directory. Returns the problems found. */
function checkSnapshotDir(snap: Snapshot): string[] {
  const problems: string[] = [];
  const mb = dirBytes(snap.dir) / 1024 / 1024;
  if (mb > MAX_SNAPSHOT_MB) problems.push(`size ${mb.toFixed(2)} MB > ${MAX_SNAPSHOT_MB} MB`);

  // Bodies on disk that the manifest does not list (an interrupted run, a hand-copied file): not verifiable.
  const listed = new Set(snap.entries.map((e) => e.file));
  for (const sub of ["cg", "rpc", "jupiter"]) {
    const d = join(snap.dir, sub);
    if (!existsSync(d)) continue;
    for (const name of readdirSync(d)) if (!listed.has(`${sub}/${name}`)) problems.push(`${sub}/${name} is not in manifest.json`);
  }

  // No stored body or side file may contain the key or its header / variable name.
  const texts: [string, string][] = snap.entries.map((e) => {
    try {
      return [e.file ?? e.id, snap.readBody(e)];
    } catch {
      return [e.file ?? e.id, ""]; // unreadable bodies are already reported by verify()
    }
  });
  for (const name of ["manifest.json", WINDOW_INDEX_FILE, TRADES_INDEX_FILE, "run.json"]) {
    if (existsSync(join(snap.dir, name))) texts.push([name, readFileSync(join(snap.dir, name), "utf8")]);
  }
  for (const [file, text] of texts) {
    SECRET_NEEDLES.forEach((needle, i) => {
      if (text.includes(needle)) problems.push(`${file} contains ${needleName(i)}`);
    });
  }

  const indexPath = join(snap.dir, WINDOW_INDEX_FILE);
  let windows = 0;
  if (existsSync(indexPath)) {
    const index = JSON.parse(readFileSync(indexPath, "utf8")) as WindowIndex;
    for (const entry of Object.values(index.entries)) {
      try {
        const stored = recordedWindowSeries(snap, entry.ticker, entry.weekend);
        problems.push(...checkWindowEntry(entry, weekendFor(entry.weekend), stored));
        windows++;
      } catch (err) {
        problems.push(`${entry.ticker}:${entry.weekend}: ${err instanceof Error ? err.message : "unreadable"}`);
      }
    }
  }

  const tradesPath = join(snap.dir, TRADES_INDEX_FILE);
  let costWindows = 0;
  if (existsSync(tradesPath)) {
    const trades = JSON.parse(readFileSync(tradesPath, "utf8")) as TradesIndex;
    const windowIndex = existsSync(indexPath) ? (JSON.parse(readFileSync(indexPath, "utf8")) as WindowIndex) : null;
    for (const [key, entry] of Object.entries(trades.entries)) {
      const measured = windowIndex?.entries[key]?.measured_pool;
      if (measured !== entry.pool) problems.push(`${TRADES_INDEX_FILE} ${key}: pool ${entry.pool} is not the measured pool (${measured ?? "none"})`);
      for (const rec of Object.values(entry.windows)) {
        if (!rec) continue;
        problems.push(...checkCostWindow(`${TRADES_INDEX_FILE} ${key} ${rec.kind}`, rec, trades.min_trades_per_side));
        costWindows++;
      }
    }
    for (const [pool, fee] of Object.entries(trades.pools)) {
      const e = fee.entry_id ? snap.get(fee.entry_id) : undefined;
      if (!e) {
        problems.push(`${TRADES_INDEX_FILE}: pool ${pool} fee without a stored pool body`);
        continue;
      }
      if (poolFeeOf(snap.read(e).data).pool_fee_percentage !== fee.pool_fee_percentage) problems.push(`${TRADES_INDEX_FILE}: pool ${pool} fee differs from its stored body`);
    }
  }

  let mints = 0;
  for (const e of snap.filter((x) => x.source === "solana-rpc" && x.meta?.kind === "mint")) {
    const v = (snap.read(e).data as { result?: { value?: { data?: { parsed?: { info?: { extensions?: unknown[] } } } } | null } }).result?.value;
    if (!Array.isArray(v?.data?.parsed?.info?.extensions)) problems.push(`${e.id}: mint account without parsed Token-2022 extensions`);
    mints++;
  }
  console.log(`${snap.dir}: ${mb.toFixed(2)} MB, ${windows} weekend windows checked, ${costWindows} trade windows checked, ${mints} mints`);
  return problems;
}

const dirs = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const reports: VerifyReport[] = [];
const extra: string[] = [];

if (dirs.length > 0) {
  for (const d of dirs) {
    const snap = loadSnapshot(resolve(d));
    reports.push(snap.verify());
    extra.push(...checkSnapshotDir(snap).map((p) => `${d}: ${p}`));
  }
} else {
  reports.push(...verifyAll(process.cwd()));
  for (const r of reports) {
    const snap = loadSnapshot(r.dir);
    extra.push(...checkSnapshotDir(snap).map((p) => `${r.dir}: ${p}`));
  }
}

let checked = 0;
let failed = 0;
for (const r of reports) {
  checked += r.checked;
  failed += r.failed.length;
  for (const f of r.failed) console.error(`MISMATCH ${r.dir}/${f.file} (${f.id}): ${f.reason}`);
  console.log(`${r.dir}: ${r.checked - r.failed.length}/${r.checked} OK`);
}
for (const p of extra) console.error(`PROBLEM ${p}`);

if (checked === 0) {
  console.log("verify-snapshot: no snapshot manifests yet (nothing to verify).");
} else if (failed > 0 || extra.length > 0) {
  console.error(`verify-snapshot: ${failed}/${checked} files failed, ${extra.length} other problems.`);
  process.exit(1);
} else {
  console.log(`verify-snapshot: ${checked} files OK.`);
}
