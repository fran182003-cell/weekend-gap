// Fails if anything that looks like the CoinGecko key reaches the browser bundle (.next/static).
// Run after `npm run build`. Checks the variable name, the auth header and, if set, the key value itself.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

const staticDir = join(process.cwd(), ".next", "static");
if (!existsSync(staticDir)) {
  console.error("check-bundle: .next/static not found. Run `npm run build` first.");
  process.exit(1);
}

const needles = ["COINGECKO_PRO_API_KEY", "x-cg-pro-api-key", "x-cg-demo-api-key"];
const key = process.env.COINGECKO_PRO_API_KEY?.trim();
if (key && key.length >= 8) needles.push(key);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const hits: string[] = [];
for (const file of walk(staticDir)) {
  const text = readFileSync(file, "utf8");
  needles.forEach((needle, i) => {
    if (text.includes(needle)) {
      // Never print the key value itself.
      hits.push(`${file}: ${i < 3 ? needle : "<key value>"}`);
    }
  });
}

if (hits.length > 0) {
  console.error("check-bundle: secret material found in the browser bundle:\n" + hits.join("\n"));
  process.exit(1);
}
console.log(`check-bundle: OK (${needles.length} patterns, no matches in .next/static).`);

// Second pass (A15): nothing shaped like a CoinGecko key (`CG-` + 16 or more characters) in the browser bundle, the
// recorded snapshot (gzip bodies are decompressed), the docs, the code or the tests. The key value is never printed.
const KEY_SHAPE = /CG-[A-Za-z0-9]{16,}/;
const roots = [".next/static", "data", "docs", "app", "components", "lib", "scripts", "tests", "README.md", ".env.example"];
const shapeHits: string[] = [];
let scanned = 0;
for (const root of roots) {
  const p = join(process.cwd(), root);
  if (!existsSync(p)) continue;
  for (const file of statSync(p).isDirectory() ? walk(p) : [p]) {
    if (/\.(png|jpg|jpeg|webp|ico|woff2?|webm|mp4)$/.test(file)) continue;
    let buf = readFileSync(file);
    if (file.endsWith(".gz")) {
      try {
        buf = gunzipSync(buf);
      } catch {
        continue;
      }
    }
    scanned++;
    if (KEY_SHAPE.test(buf.toString("utf8"))) shapeHits.push(file);
  }
}
if (shapeHits.length > 0) {
  console.error("check-bundle: text shaped like a CoinGecko key in:\n" + shapeHits.join("\n"));
  process.exit(1);
}
console.log(`check-bundle: OK (no CoinGecko-key-shaped text in ${scanned} files of ${roots.join(", ")}).`);
