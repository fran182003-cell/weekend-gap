// Runs Playwright with the given arguments, then deletes its output (traces, videos, screenshots of failures, reports).
// CI keeps it, to upload it when a run fails; KEEP_TEST_RESULTS=1 keeps it locally.
import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";

const run = spawnSync("npx", ["playwright", "test", ...process.argv.slice(2)], { stdio: "inherit" });
if (!process.env.CI && process.env.KEEP_TEST_RESULTS !== "1") {
  for (const dir of ["test-results", "playwright-report", "blob-report"]) rmSync(dir, { recursive: true, force: true });
}
process.exit(run.status ?? 1);
