// Desk (B9): "Paper ticket" on every Replay row, mobile table affordances, 404 page. Recorded snapshot, no key.
import { expect, test } from "@playwright/test";
import { openFolds } from "./open-folds";
import { NEEDS_RECORDING, RECORDED } from "./recording";

test.skip(!RECORDED, NEEDS_RECORDING);


test.beforeEach(async ({ page }) => {
  await openFolds(page);
});

test("Replay row: Paper ticket opens that ticker with the weekend and the observation time already chosen", async ({ page }) => {
  await page.goto("/?weekend=2025-10-11&obs=sat12");
  const link = page.locator('[data-testid^="paper-ticket-"]').first();
  await expect(link).toBeVisible();
  const href = await link.getAttribute("href");
  expect(href).toMatch(/^\/t\/[A-Za-z]+x\?weekend=2025-10-11&obs=sat12#ticket$/);
  await link.click();
  await expect(page).toHaveURL(/\/t\/[A-Za-z]+x\?weekend=2025-10-11&obs=sat12#ticket/);
  const ticket = page.getByTestId("ticket");
  await expect(ticket).toBeVisible();
  await expect(ticket).toContainText("Saturday 12:00 ET");
  await expect(ticket).toContainText("weekend of");
});

test("ticket at Saturday 12:00 ET: the note says the costs are the ticker's typical ones, not that they are hidden", async ({ page }) => {
  await page.goto("/t/NVDAx?weekend=2025-10-11&obs=sat12");
  const note = page.getByTestId("ticket-cost-note");
  await expect(note).toContainText("typical costs");
  await expect(note).toContainText("only exist at Sunday 19:00 ET");
  await expect(note).not.toContainText("not shown");
  await expect(page.getByTestId("ticket-cost-entry")).toContainText(/typical|median|ticker/i);
});

test("ticket at Sunday 19:00 ET: no typical-costs note", async ({ page }) => {
  await page.goto("/t/NVDAx");
  await expect(page.getByTestId("ticket-cost-note")).toHaveCount(0);
});

test("wallet: the portfolio sentence reads '1 in 20 recorded weekends cost this portfolio $X or more'", async ({ page }) => {
  await page.goto("/wallet?example=1");
  const s = page.getByTestId("portfolio-p5-sentence");
  await expect(s).toContainText(/^1 in 20 recorded weekends cost this portfolio \$[\d,.]+ or more \(−[\d.]+%\)/);
  await expect(page.getByTestId("portfolio-p5")).not.toContainText("−");
});

test("wallet: 'not measurable' in Cost of leaving now is small neutral text on one block, never the big red figure", async ({ page }) => {
  await page.goto("/wallet?example=1");
  const costs = page.getByTestId("exit-cost-usd");
  const n = await costs.count();
  expect(n).toBeGreaterThan(0);
  let small = 0;
  for (let i = 0; i < n; i++) {
    const el = costs.nth(i);
    const text = (await el.innerText()).trim();
    const style = await el.evaluate((e) => {
      const c = getComputedStyle(e);
      return { size: parseFloat(c.fontSize), cls: e.className };
    });
    if (/not measurable/i.test(text)) {
      small++;
      expect(style.size).toBeLessThanOrEqual(13);
      expect(style.cls).not.toContain("text-down");
      expect(style.cls).toContain("text-muted");
    } else {
      expect(text).toMatch(/^(−\$[\d,.]+|≈ \$0)$/);
    }
  }
  expect(small).toBeGreaterThan(0);
});

// The wallet cards must read complete: no text clipped by its box (scrollWidth > clientWidth) and no page overflow.
for (const width of [390, 1440]) {
  test(`wallet cards at ${width} px: no clipped text in the risk and hold blocks`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/wallet?example=1");
    await expect(page.getByTestId("exit-or-hold").first()).toBeVisible();
    const clipped = await page.evaluate(() => {
      const out: string[] = [];
      for (const root of document.querySelectorAll('[data-testid="exposure-card"]')) {
        for (const el of root.querySelectorAll("dt, dd, p, span, h3, h4")) {
          const h = el as HTMLElement;
          if (h.clientWidth > 0 && h.scrollWidth > h.clientWidth + 1) out.push(`${root.getAttribute("data-ticker")}: ${h.textContent?.trim().slice(0, 40)} (${h.scrollWidth}>${h.clientWidth})`);
        }
      }
      return out;
    });
    expect(clipped).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  });
}

test("wallet cards: P5, worst and median appear once per card (in Monday gap risk); the hold side only relates them to the cost", async ({ page }) => {
  await page.goto("/wallet?example=1");
  const cards = page.getByTestId("exposure-card");
  expect(await cards.count()).toBe(7);
  for (const card of await cards.all()) {
    const risk = card.locator('section[aria-label$="Monday gap risk"]');
    const figures = await risk.locator('[data-variant="all"] dd.font-mono.font-semibold').allInnerTexts();
    expect(figures).toHaveLength(3);
    const hold = await card.getByTestId("exit-or-hold").innerText();
    for (const f of figures) expect(hold).not.toContain(f);
    expect(hold).not.toContain("Typical (median)");
    expect(hold).not.toContain("Worst recorded");
    await expect(card.getByTestId("hold-summary")).toContainText(/bad Monday/i);
  }
});

test("Desk at 390 px: scroll hint and edge fade, fixed ticker column, compact rows, one-line legal band", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/?weekend=2025-10-11");
  const scroller = page.getByTestId("board-scroll");
  await expect(scroller).toBeVisible();
  // More columns to the right: the hint and the fade say so; the page itself does not scroll sideways.
  await expect(page.getByTestId("board-scroll-hint")).toBeVisible();
  await expect(page.getByTestId("board-scroll-fade")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  // The ticker column stays put while the table scrolls.
  const firstTicker = page.locator('[data-testid^="board-row-"] th[scope="row"]').first();
  const before = await firstTicker.boundingBox();
  await scroller.evaluate((el) => (el.scrollLeft = el.scrollWidth));
  await expect(page.getByTestId("board-scroll-fade")).toHaveCount(0);
  const after = await firstTicker.boundingBox();
  expect(Math.abs((after?.x ?? 0) - (before?.x ?? 99))).toBeLessThan(2);
  // Compact rows: the first data row is not much taller than its content.
  const row = await page.locator('[data-testid^="board-row-"]').first().boundingBox();
  expect(row!.height).toBeLessThanOrEqual(84);
  // Legal band: one line.
  const band = page.getByRole("note", { name: "Legal notice" });
  await expect(band).toContainText("Not financial advice");
  const lines = await band.evaluate((el) => {
    const r = document.createRange();
    r.selectNodeContents(el);
    return new Set(Array.from(r.getClientRects()).filter((q) => q.width > 8 && q.right <= window.innerWidth).map((q) => Math.round(q.top))).size;
  });
  expect(lines).toBe(1);
  expect((await band.boundingBox())!.height).toBeLessThanOrEqual(36);
});

test("/no-existe answers 404 with the app's own page and a link back to the Desk", async ({ page }) => {
  const res = await page.goto("/no-existe");
  expect(res?.status()).toBe(404);
  const nf = page.getByTestId("not-found");
  await expect(nf).toContainText("This page does not exist");
  await expect(nf.getByRole("link", { name: "Back to the Desk" })).toHaveAttribute("href", "/");
  // Same dark look as the rest of the app: dark background, the site header and the legal band are there.
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const [r, g, b] = bg.match(/\d+/g)!.map(Number);
  expect(r + g + b).toBeLessThan(150);
  await expect(page.getByRole("link", { name: "Desk", exact: true }).first()).toBeVisible();
  await expect(page.getByRole("note", { name: "Legal notice" })).toBeVisible();
  await nf.getByRole("link", { name: "Back to the Desk" }).click();
  await expect(page).toHaveURL(/\/$/);
});
