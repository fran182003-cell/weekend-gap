// Ticker page (A9) and "verify" on every highlighted figure (V1). Runs against the recorded snapshot (no key).
import { expect, test, type ConsoleMessage } from "@playwright/test";
import { openFolds } from "./open-folds";
import { NEEDS_RECORDING, RECORDED } from "./recording";

test.skip(!RECORDED, NEEDS_RECORDING);


test.beforeEach(async ({ page }) => {
  await openFolds(page);
});

function collectErrors(page: import("@playwright/test").Page): string[] {
  const errors: string[] = [];
  page.on("console", (m: ConsoleMessage) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

test("NVDAx: extreme-event weekend, 08:55 ET candle facts, every figure verifiable, no console errors", async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto("/t/NVDAx");

  await expect(page.getByTestId("mode-banner")).toContainText("Replay");
  await expect(page.getByTestId("disclaimer").first()).toBeVisible();
  await expect(page.getByTestId("extreme-event")).toContainText("Extreme event");
  await expect(page.getByTestId("extreme-event").getByRole("link", { name: /8-K/ }).first()).toHaveAttribute("href", /sec\.gov/);
  await expect(page.getByTestId("weekend-path-chart").locator("svg").first()).toBeVisible();
  await expect(page.getByTestId("monday-zoom-chart").locator("svg").first()).toBeVisible();
  await expect(page.getByTestId("candle-facts")).toContainText("08:55–09:00 ET");
  await expect(page.getByTestId("candle-facts")).toContainText("cannot tell whether");

  // Every highlighted figure carries its Verify button.
  const figures = page.getByTestId("figure");
  expect(await figures.count()).toBeGreaterThanOrEqual(12);
  for (const f of await figures.all()) {
    await expect(f).not.toHaveAttribute("data-verify", "missing");
    await expect(f.getByTestId("verify-trigger")).toHaveCount(1);
  }

  // Table: every weekend, excluded ones with their reason, the extreme event flagged.
  const rows = page.getByTestId("weekend-row");
  expect(await rows.count()).toBeGreaterThan(50);
  await expect(page.locator('[data-testid="weekend-row"][data-extreme="true"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="weekend-row"][data-status="excluded"]').first()).toContainText(/no trade within/);

  // Attribution next to the charts and the table.
  expect(await page.getByTestId("attribution").count()).toBeGreaterThanOrEqual(4);

  // Verify: keyboard open, calculation with inputs, sha256, Escape closes and focus returns.
  const trigger = page.locator('[data-testid="verify-trigger"][data-verify-id="NVDAx.2026-11-21.sun19.g"]').first();
  await trigger.focus();
  await page.keyboard.press("Enter");
  const dialog = page.locator("dialog[open]");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("verify-calculation")).toHaveText(/^g = [\d.,]+ \/ [\d.,]+ − 1 = [+−][\d.]+ %$/);
  await expect(dialog).toContainText(/sha256: [0-9a-f]{64}/);
  await expect(dialog).toContainText("/ohlcv/minute");
  await page.keyboard.press("Escape");
  await expect(page.locator("dialog[open]")).toHaveCount(0);
  await expect(trigger).toBeFocused();

  // Aggregate figure: the sample with excluded weekends by reason.
  await page.locator('[data-testid="verify-trigger"][data-verify-id="default.all.mondayAboveWeekend"]').click();
  await expect(page.locator("dialog[open]").getByTestId("verify-sample")).toContainText("excluded (not in n)");
  await page.keyboard.press("Escape");

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
});

test("other tickers, another observation time and a selected weekend render without errors", async ({ page }) => {
  const errors = collectErrors(page);
  for (const path of ["/t/TSLAx", "/t/spyx?obs=sat12", "/t/NVDAx?weekend=2025-10-11"]) {
    await page.goto(path);
    await expect(page.getByTestId("weekend-table")).toBeVisible();
    for (const f of await page.getByTestId("figure").all()) await expect(f.getByTestId("verify-trigger")).toHaveCount(1);
  }
  expect(errors).toEqual([]);
});

test("unknown ticker and bad weekend show a clear message", async ({ page }) => {
  // v3 #10: the status is a real 404, not a 200 with a "not found" body.
  for (const bad of ["/t/NOPE", "/t/FOO"]) {
    const res = await page.goto(bad);
    expect(res?.status(), bad).toBe(404);
    await expect(page.getByTestId("not-found")).toBeVisible();
  }
  expect((await page.goto("/t/NVDAx"))?.status()).toBe(200);
  await page.goto("/t/NVDAx?weekend=2020-01-04");
  await expect(page.getByRole("alert").filter({ hasText: /not recorded|unavailable/i })).toBeVisible();
});
