// Live overlay on the Desk (A12b). The server runs in DATA_MODE=snapshot, so the real /api/live answers `replay`
// without any request. The live and market-open cases intercept /api/live in the browser with fixtures built by the
// real builder from invented candles (tests/unit/live-fixtures.test.ts).
import { readFileSync } from "node:fs";

import { expect, test, type ConsoleMessage, type Page } from "@playwright/test";

import type { LiveResponse } from "../../lib/live/types";
import { NEEDS_RECORDING, RECORDED } from "./recording";

test.skip(!RECORDED, NEEDS_RECORDING);


const fixture = (name: string) => JSON.parse(readFileSync(`tests/e2e/fixtures/${name}`, "utf8")) as LiveResponse;

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => {
    // Prefetch 404s of routes outside this test are not ours (see nota A8); everything else counts.
    if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

async function serveLive(page: Page, body: LiveResponse): Promise<{ calls: () => number }> {
  let n = 0;
  await page.route((u) => u.pathname === "/api/live", async (route) => {
    n++;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
  });
  return { calls: () => n };
}

test("snapshot mode: the real /api/live says replay, the Replay desk stays the default", async ({ page }) => {
  const errors = collectErrors(page);
  const res = page.waitForResponse((r) => r.url().includes("/api/live?obs=sun19"));
  await page.goto("/");
  expect((await res).status()).toBe(200);
  const badge = page.getByTestId("live-badge");
  await expect(badge).toHaveAttribute("data-state", "replay");
  // The reason depends on today's clock: market hours or overnight win over the data mode; inside a weekend window it is
  // the data mode. Never live, never a request to CoinGecko.
  await expect(badge).toHaveAttribute("data-reason", /^(market_open|market_overnight|snapshot_mode|calendar_out_of_range)$/);
  await expect(page.getByTestId("live-banner-title")).not.toBeEmpty();
  await expect(page.getByTestId("live-countdown")).toContainText(/\(in [0-9d hm:]+\)/);
  await expect(page.getByTestId("live-row")).toHaveCount(0);
  await expect(page.getByTestId("mode-banner")).toContainText("Replay");
  await expect(page.getByTestId("board")).toBeVisible();
  expect(errors).toEqual([]);
});

test("market open: banner with the next window and a ticking countdown, Replay below", async ({ page }) => {
  const errors = collectErrors(page);
  const wed = fixture("live-replay-wed-2026-12-02.json");
  await page.clock.install({ time: new Date(wed.as_of) });
  await serveLive(page, wed);
  await page.goto("/");
  await expect(page.getByTestId("live-badge")).toHaveAttribute("data-reason", "market_open");
  await expect(page.getByTestId("live-banner-title")).toHaveText("Market open: the weekend gap is closed.");
  await expect(page.getByTestId("live-countdown")).toHaveText(/^Next window: Fri 16:00 ET \(in 2d 0[45]h \d\dm\)\.$/);
  await expect(page.getByTestId("live-row")).toHaveCount(0);
  await expect(page.getByTestId("mode-banner")).toHaveAttribute("data-mode", "snapshot");
  expect(errors).toEqual([]);
});

test("weekend in progress: LIVE rows with C_fri, latest price and age, m_now / m with Verify, warnings, refresh", async ({ page }, info) => {
  const errors = collectErrors(page);
  const sun = fixture("live-sun-2026-11-22.json");
  // Two edge cases on top of that Sunday: an old price (MSTRx) and a ticker whose pools all failed (CRCLx).
  sun.rows = sun.rows.map((r) =>
    r.ticker === "MSTRx"
      ? { ...r, last: { ...r.last!, age_min: 95, stale: true }, warnings: [...r.warnings, "stale_price"] }
      : r.ticker === "CRCLx"
        ? { ...r, status: "error", error: "rate_limited", last: null, m_now: null, m: null, pool: null, receipt_ids: [], verify: {} }
        : r,
  );
  await page.clock.install({ time: new Date(sun.as_of) });
  const live = await serveLive(page, sun);
  await page.goto("/");

  const badge = page.getByTestId("live-badge");
  await expect(badge).toHaveAttribute("data-state", "live");
  await expect(badge).toContainText("LIVE · NYSE closed (weekend) until Mon 2026-11-23 09:30 ET");
  await expect(page.getByTestId("live-row")).toHaveCount(7);

  const nvda = page.locator('[data-testid="live-row"][data-ticker="NVDAx"]');
  await expect(nvda).toContainText("$200.00");
  await expect(nvda).toContainText("$208.00");
  await expect(nvda).toContainText("5 min ago");
  await expect(nvda).toContainText("+4.00%");
  await expect(nvda).toContainText("+5.00%");
  await expect(nvda.getByTestId("verify-trigger")).toHaveCount(2);

  await expect(page.locator('[data-testid="live-row"][data-ticker="MSTRx"]')).toHaveAttribute("data-stale", "true");
  await expect(page.locator('[data-testid="live-row"][data-ticker="MSTRx"]')).toContainText("old price · 1 h 35 min ago");
  await expect(page.locator('[data-testid="live-row-notes"][data-ticker="CRCLx"]')).toContainText("Price unavailable: rate limited by the API.");
  await expect(page.locator('[data-testid="live-row-notes"][data-ticker="TSLAx"]')).toContainText("ranking may be incomplete");
  await expect(page.locator('[data-testid="live-row-notes"][data-ticker="MSTRx"]')).toContainText("Price is old");
  await expect(badge.getByTestId("attribution")).toContainText("GeckoTerminal");

  // Screenshot before any focus scrolls the table sideways.
  await badge.scrollIntoViewIfNeeded();
  // Only with SHOTS=1: a normal run must not rewrite tracked files.
  if (process.env.SHOTS === "1") await badge.screenshot({ path: `test-results/shots/a12b-live-${info.project.name}.png` });

  // Verify m_now: the calculation from the API and live receipts (sha256), labelled as not in the snapshot.
  await nvda.getByTestId("verify-trigger").first().click();
  const dialog = page.locator("dialog[open]");
  await expect(dialog.getByTestId("verify-calculation")).toHaveText("m_now = 208.00 / 200.00 − 1 = +4.00 %");
  await expect(dialog).toContainText(/sha256: [0-9a-f]{64}/);
  await expect(dialog.getByTestId("verify-live-note")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  // The Replay desk is still below, unchanged.
  await expect(page.getByTestId("mode-banner")).toContainText("Replay");
  await expect(page.getByTestId("board")).toBeVisible();

  // No horizontal overflow of the page (the table scrolls inside its box).
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  // Refresh after refresh_after_s (60 s).
  const before = live.calls();
  await page.clock.runFor(61_000);
  await expect.poll(live.calls).toBeGreaterThan(before);
  await expect(page.getByTestId("live-row")).toHaveCount(7);

  expect(errors).toEqual([]);
});

test("/api/live down: the browser calendar still shows the market status and says it is retrying", async ({ page }) => {
  await page.route((u) => u.pathname === "/api/live", (route) => route.fulfill({ status: 500, contentType: "application/json", body: '{"api":1,"error":"internal_error","message":"Internal error"}' }));
  await page.goto("/");
  await expect(page.getByTestId("live-badge")).toHaveAttribute("data-state", "error");
  await expect(page.getByTestId("market-clock")).toBeVisible();
  await expect(page.getByTestId("live-badge")).toContainText("Live status could not be loaded");
  await expect(page.getByTestId("board")).toBeVisible();
});
