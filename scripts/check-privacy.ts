// Privacy check (project rule): no wallet address of an anonymous person in the repo, even if public.
// Exits 1 on any finding. Used in CI.
//
//   npm run check-privacy                      every file in the git index (what would be committed / pushed)
//   npm run check-privacy -- --untracked       also untracked files that are not ignored
//   npm run check-privacy -- <file> [...]      only the given files
//
// Rules (lib/data/privacy.ts):
//   1. JSON under data/ and tests/ (.json and .json.gz): trade signers or transactions (`tx_from_address`, `tx_hash`),
//      holder lists (`holders[].address`), wallet fields (`owner`, `delegate`, `wallet_address`, `taker`, …), wallet
//      RPC requests (`getTokenAccountsByOwner` …) and wallet-related names (`/onchain/wallets/<addr>`, `…-holder-<addr>`)
//      may only hold entity addresses (each with its public source) or program ids;
//   2. source and prose under data/, tests/, lib/, app/, components/, scripts/: an address on a line that talks about
//      wallets (wallet, owner, holder, trader…) must be an entity, a program or a universe mint.
// Findings print a shortened address (first and last 4 characters), never the full one.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { gunzipSync } from "node:zlib";

import { scanJson, scanText, type PrivacyFinding } from "../lib/data/privacy";

const JSON_ROOTS = ["data/", "tests/"];
const TEXT_ROOTS = ["data/", "tests/", "lib/", "app/", "components/", "scripts/"];
const TEXT_EXT = /\.(ts|tsx|js|mjs|cjs|md|txt|csv|ya?ml)$/i;

function gitFiles(untracked: boolean): string[] {
  const args = untracked ? ["ls-files", "-z", "--cached", "--others", "--exclude-standard"] : ["ls-files", "-z"];
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
    .split("\0")
    .filter(Boolean);
}

function readText(file: string): string | null {
  let buf = readFileSync(file);
  if (file.endsWith(".gz")) {
    try {
      buf = gunzipSync(buf);
    } catch {
      return null;
    }
  }
  if (buf.includes(0)) return null; // binary (images, fonts)
  return buf.toString("utf8");
}

const args = process.argv.slice(2);
const explicit = args.filter((a) => !a.startsWith("--"));
const files = (explicit.length > 0 ? explicit : gitFiles(args.includes("--untracked"))).filter((f) => existsSync(f) && statSync(f).isFile());

const findings: PrivacyFinding[] = [];
let scanned = 0;
for (const file of files) {
  const text = readText(file);
  if (text === null) continue;
  scanned++;
  // The file name too (e.g. data/…/05-wallet-balances-<addr>.json).
  findings.push(...scanText(file, file).map((f) => ({ ...f, where: "file name" })));
  const isJson = /\.json(\.gz)?$/i.test(file);
  if (isJson && JSON_ROOTS.some((r) => file.startsWith(r))) {
    try {
      findings.push(...scanJson(JSON.parse(text), file));
    } catch {
      findings.push(...scanText(text, file)); // not valid JSON: scan it as text
    }
  } else if (TEXT_EXT.test(file) && TEXT_ROOTS.some((r) => file.startsWith(r))) {
    findings.push(...scanText(text, file));
  }
}

for (const f of findings) console.error(`PRIVACY ${f.file} ${f.where}: ${f.rule} ${f.address}`);
if (findings.length > 0) {
  console.error(
    `check-privacy: ${findings.length} finding(s) in ${new Set(findings.map((f) => f.file)).size} file(s). ` +
      "Only entity addresses with a public source (lib/data/privacy.ts) may appear as wallets.",
  );
  process.exit(1);
}
console.log(`check-privacy: ${scanned} files scanned, no anonymous wallet addresses.`);
