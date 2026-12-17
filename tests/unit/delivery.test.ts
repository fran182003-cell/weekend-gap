// What a reader sees first: the README has its sections, the env
// template holds no real key, the licence is MIT and the key never gets a NEXT_PUBLIC_ name.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const root = process.cwd();
const read = (f: string) => readFileSync(join(root, f), "utf8");

describe("delivery files", () => {
  const readme = read("README.md");

  it("README has its sections, the quick start with your own key and the notices", () => {
    for (const h of ["How the CoinGecko API is used", "How Solana is used", "Run it locally", "Data & limitations"]) {
      expect(readme, h).toContain(`\n## ${h}\n`);
    }
    for (const c of ["npm ci", "npm run snapshot", "npm run build && npm start", "COINGECKO_PRO_API_KEY"]) expect(readme).toContain(c);
    expect(readme).toMatch(/Analyst plan or above/);
    expect(readme).toMatch(/Not financial advice/i);
    expect(readme).toMatch(/Powered by \[CoinGecko\]\(https:\/\/www\.coingecko\.com\)/);
    expect(readme).not.toMatch(/vercel/i);
  });

  it("every image and local link of the README exists", () => {
    const targets = [...readme.matchAll(/\]\(((?!https?:|#)[^)]+)\)/g)].map((m) => m[1].split("#")[0]);
    expect(targets.length).toBeGreaterThan(5);
    for (const t of targets) expect(existsSync(join(root, t)), t).toBe(true);
  });

  it("the repository carries no market data: git ignores everything under data/ except its notes", () => {
    const res = spawnSync("git", ["ls-files", "-co", "--exclude-standard", "data"], { cwd: root, encoding: "utf8" });
    if (res.status !== 0) return; // a copy without git history
    expect(res.stdout.trim().split("\n").sort()).toEqual(["data/README.md", "data/snapshot/.gitkeep"]);
  });

  it(".env.example has no real key and no NEXT_PUBLIC_ name", () => {
    const env = read(".env.example");
    expect(env).toMatch(/^COINGECKO_PRO_API_KEY=\s*$/m);
    expect(env).not.toMatch(/CG-[A-Za-z0-9]{8,}/);
    expect(env).not.toMatch(/^\s*NEXT_PUBLIC_\w*(KEY|COINGECKO)/im);
  });

  it("no source file reads the key from a NEXT_PUBLIC_ variable", () => {
    const res = spawnSync("grep", ["-rEl", "NEXT_PUBLIC_[A-Z_]*(COINGECKO|API_KEY)", "app", "components", "lib", "scripts", "next.config.ts"], {
      cwd: root,
      encoding: "utf8",
    }); // grep exits 1 when there is no match
    expect(res.status).toBe(1);
    expect(res.stdout.trim()).toBe("");
  });

  it("licence is MIT", () => {
    expect(read("LICENSE")).toMatch(/MIT License/);
    expect(JSON.parse(read("package.json")).license).toBe("MIT");
  });

  it(".env is ignored by git", () => {
    expect(read(".gitignore")).toMatch(/^\.env$/m);
  });
});
