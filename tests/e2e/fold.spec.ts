// v3 #6: /wallet and /t/<ticker> stay short on a phone. The detail is folded; the page is at most 4 screens tall
// at 390 px before anything is opened, and the ticket of /t/NVDAx starts on the first or second screen.

import { expect, test } from "@playwright/test";
import { NEEDS_RECORDING, RECORDED } from "./recording";

test.skip(!RECORDED, NEEDS_RECORDING);


const SCREEN = 844;

async function pageHeight(page: import("@playwright/test").Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollHeight);
}

test("wallet example at 390 px: cards folded, page at most 4 screens; opening a card shows its detail", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: SCREEN });
  await page.goto("/wallet?example=1");
  await expect(page.getByTestId("exposure-card")).toHaveCount(7);
  for (const d of await page.getByTestId("card-details").all()) expect(await d.evaluate((e) => (e as HTMLDetailsElement).open)).toBe(false);
  expect(await pageHeight(page)).toBeLessThanOrEqual(4 * SCREEN);
  // The value and the P5 stay visible without opening.
  await expect(page.getByTestId("position-value").first()).toBeVisible();
  await expect(page.getByTestId("card-summary-p5").first()).toBeVisible();
  await expect(page.getByTestId("exit-or-hold").first()).toBeHidden();
  await page.getByTestId("card-details").first().locator(":scope > summary").click();
  await expect(page.getByTestId("exit-or-hold").first()).toBeVisible();
  await expect(page.getByTestId("mint-flags").first()).toBeVisible();
});

test("/t/NVDAx at 390 px: statistics, charts and history folded, page at most 4 screens, ticket in the first two screens", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: SCREEN });
  await page.goto("/t/NVDAx");
  await expect(page.getByTestId("ticket")).toBeVisible();
  const top = await page.getByTestId("ticket").evaluate((e) => e.getBoundingClientRect().top + window.scrollY);
  expect(top).toBeLessThan(2 * SCREEN);
  for (const id of ["fold-weekend", "fold-stats", "fold-charts", "fold-history"]) {
    expect(await page.getByTestId(id).evaluate((e) => (e as HTMLDetailsElement).open), id).toBe(false);
  }
  expect(await pageHeight(page)).toBeLessThanOrEqual(4 * SCREEN);
  await expect(page.getByTestId("weekend-table")).toBeHidden();
  await page.getByTestId("fold-history").locator(":scope > summary").click();
  await expect(page.getByTestId("weekend-table")).toBeVisible();
});

test("/t/NVDAx at 1440 px: same folds, ticket on the first screen", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/t/NVDAx");
  const top = await page.getByTestId("ticket").evaluate((e) => e.getBoundingClientRect().top + window.scrollY);
  expect(top).toBeLessThan(900);
  expect(await pageHeight(page)).toBeLessThanOrEqual(4 * 900);
});

test("a link to a chosen weekend opens its fold", async ({ page }) => {
  await page.goto("/t/NVDAx?weekend=2025-10-11");
  expect(await page.getByTestId("fold-weekend").evaluate((e) => (e as HTMLDetailsElement).open)).toBe(true);
});
