// A16: the demo walk-through, the one recorded for the video. Runs against `next start` with DATA_MODE=snapshot (no key,
// no network). NVDAx weekend of Nov 20-23, 2026 is the star case; the wallet is the labelled example portfolio, never a
// real address. Captures are readable on GitHub: the 1440x900 viewport or a single section, never a whole long page.
// The devnet block of the ticket is only shown, never signed (no wallet, no network). By default captures and video go to the test output folder;
// DEMO_CAPTURES=1 writes the numbered PNGs to docs/screenshots/ (npm run demo).
import path from "node:path";

import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { NEEDS_RECORDING, RECORDED } from "./recording";

test.skip(!RECORDED, NEEDS_RECORDING);


const OUT = process.env.DEMO_CAPTURES === "1";
test.use({ viewport: { width: 1440, height: 900 }, video: "on" });

// Only the captures the README shows are written to docs/screenshots/; the rest stay in the test output folder.
const README_SHOTS = new Set(["01-desk-nvdax-case", "02-desk-reveal-cost", "03-ticket-reveal-devnet", "04-wallet-exit-or-hold"]);
function outFile(info: TestInfo, name: string) {
  return OUT && README_SHOTS.has(name) ? path.join("docs", "screenshots", `${name}.png`) : info.outputPath(`${name}.png`);
}

/** Viewport capture (1440x900) after scrolling the target to the top of the screen, under the sticky header. */
async function shotView(page: Page, info: TestInfo, name: string, target?: Locator) {
  await page.waitForLoadState("networkidle");
  if (target) await target.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - 70));
  else await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(150);
  await page.screenshot({ path: outFile(info, name) });
}

/** Capture of one section, cropped to it. */
async function shotSection(page: Page, info: TestInfo, name: string, target: Locator) {
  await page.waitForLoadState("networkidle");
  await target.scrollIntoViewIfNeeded();
  // The sticky header and the fixed legal band would float over the middle of a tall element capture.
  const hide = await page.addStyleTag({ content: 'body > header, [aria-label="Legal notice"] { visibility: hidden !important; }' });
  await target.screenshot({ path: outFile(info, name) });
  await hide.evaluate((el) => (el as HTMLElement).remove());
}

test("demo: Desk (NVDAx case, m/g/r in plain words, Reveal Monday with cost), NVDAx ticket and Reveal, example wallet with sizing and exit-or-hold", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "the demo is recorded at desktop size");
  const errors: string[] = [];
  const external: string[] = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (!["localhost", "127.0.0.1"].includes(u.hostname) && u.protocol.startsWith("http")) external.push(r.url());
  });

  // 1. Desk: the NVDAx case first, m/g/r in plain words, Monday still hidden.
  const t0 = Date.now();
  await page.goto("/");
  await expect(page.getByTestId("nvda-case")).toBeVisible();
  const firstScreenMs = Date.now() - t0;
  console.log(`first screen (Desk, load + case visible): ${firstScreenMs} ms`);
  await expect(page.getByTestId("extreme-event-badge").first()).toContainText(/extreme event/i);
  await expect(page.getByTestId("case-path")).toContainText(/\$\d+\.\d\d/);
  await expect(page.getByTestId("plain-words")).toContainText("What the weekend trader gets");
  await expect(page.getByTestId("board")).toHaveAttribute("data-revealed", "false");
  await shotView(page, info, "01-desk-nvdax-case");

  // 2. Reveal Monday: the open and r after cost, side by side with the weekend price.
  await page.getByTestId("reveal-monday").click();
  await expect(page.getByTestId("board")).toHaveAttribute("data-revealed", "true");
  await expect(page.getByRole("columnheader", { name: /O_mon/ })).toBeVisible();
  await expect(page.getByTestId("pooled-stat")).toContainText(/of\s*\d+/);
  const tiers = page.getByTestId("board-row-NVDAx").getByTestId("cost-tiers");
  await expect(tiers).toContainText("after observed cost");
  await page.getByTestId("cost-toggle-NVDAx").click();
  await expect(page.locator("#cost-detail-NVDAx").getByTestId("cost-tier-25k+")).toContainText("not enough trades");
  // At 1440 px the revealed table and the cost fold-out fit without sideways scroll (v3 #4), so nothing is cut or covered.
  const fit = await page.getByTestId("board-scroll").evaluate((el) => ({ scrollWidth: el.scrollWidth, clientWidth: el.clientWidth, scrollLeft: el.scrollLeft }));
  expect(fit.scrollWidth, "Desk table overflows at 1440 px").toBeLessThanOrEqual(fit.clientWidth);
  expect(fit.scrollLeft).toBe(0);
  await shotView(page, info, "02-desk-reveal-cost", page.getByTestId("board"));

  // 3. Ticker NVDAx: the weekend ticket, written before Monday is shown.
  await page.getByTestId("board-row-NVDAx").getByRole("link", { name: "NVDAx" }).click();
  await expect(page).toHaveURL(/\/t\/NVDAx/);
  await expect(page.getByTestId("extreme-event")).toContainText("Extreme event");
  const ticket = page.getByTestId("ticket");
  await expect(ticket).toContainText("Paper only");
  await expect(page.getByTestId("ticket-risk")).toContainText(/Worst recorded weekend: 20\d\d-\d\d-\d\d/);
  await expect(page.getByTestId("ticket-settlement")).toHaveCount(0);
  await shotSection(page, info, "03a-ticket-nvdax-before-monday", ticket);

  // 4. Reveal Monday on the ticket, with the devnet block visible (not signed: no wallet is connected here).
  await page.getByTestId("ticket-reveal-monday").click();
  await expect(page.getByTestId("ticket-settlement")).toBeVisible();
  await expect(page.getByTestId("settle-gross")).toContainText("%");
  const paper = page.getByTestId("paper-ticket");
  await expect(paper).toBeVisible();
  await expect(page.getByTestId("paper-ticket-badge")).toHaveText(/devnet · no value/i);
  await expect(page.getByTestId("paper-ticket-memo")).toHaveText(/^weekend-gap:v1:[0-9a-f]{64}$/);
  await expect(page.getByTestId("paper-ticket-committed")).toHaveCount(0);
  await shotSection(page, info, "03-ticket-reveal-devnet", ticket);

  // 5. Wallet: the labelled example portfolio, sizing and exit or hold. Never a real address.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /wallet/i }).click();
  await expect(page).toHaveURL(/\/wallet/);
  await page.getByTestId("try-example").click();
  await expect(page.getByTestId("example-label")).toContainText("Example portfolio — not a real wallet");
  await expect(page.getByTestId("exposure-card")).toHaveCount(7);
  await expect(page.getByTestId("total-value")).not.toBeEmpty();
  await expect(page.getByTestId("exit-or-hold")).toHaveCount(7);
  await expect(page.getByTestId("sizing-control")).toBeVisible();
  await shotView(page, info, "05-wallet-example-top");
  // The position card is collapsed by default: open the first one so the capture shows the exit-or-hold figures.
  await page.getByTestId("exposure-card").first().locator("details > summary").first().click();
  const exit = page.getByTestId("exit-or-hold").first();
  await expect(exit).toContainText("Cost of leaving now");
  await expect(exit).toContainText("Monday gap if held");
  await shotSection(page, info, "04-wallet-exit-or-hold", page.getByTestId("exposure-card").first());


  // 6. Methodology: how every figure is measured.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /methodology/i }).click();
  await expect(page).toHaveURL(/\/methodology/);
  await shotView(page, info, "06-methodology");

  expect(external, "requests outside localhost").toEqual([]);
  expect(errors).toEqual([]);
  expect(firstScreenMs, "first screen over 3 s").toBeLessThan(3000);
});
