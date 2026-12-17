// A15: the whole journey (Desk -> Reveal Monday -> ticker -> wallet example), the pasted address in snapshot mode,
// attribution + legal notice on every page, the legal band never hides content, zero console errors on every route,
// no request leaves localhost, and the load budget. Runs against `next start` with DATA_MODE=snapshot, no key.
import { expect, test, type ConsoleMessage, type Page } from "@playwright/test";
import { openFolds } from "./open-folds";
import { NEEDS_RECORDING, RECORDED, recordedPool } from "./recording";

test.skip(!RECORDED, NEEDS_RECORDING);


test.beforeEach(async ({ page }) => {
  await openFolds(page);
});

const ROUTES = ["/", "/t/NVDAx", "/t/SPYx", "/wallet", "/wallet?example=1", "/methodology"];
const CG_HOST = /^https:\/\/(www\.)?(coingecko\.com|geckoterminal\.com)\//;

// Every console error counts, including "Failed to load resource" (prefetch 404s must not exist any more).
function watch(page: Page) {
  const errors: string[] = [];
  const external: string[] = [];
  page.on("console", (m: ConsoleMessage) => {
    if (m.type() === "error" || m.type() === "warning") errors.push(`${m.type()}: ${m.text()}`);
  });
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("response", (r) => {
    if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`);
  });
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (!["localhost", "127.0.0.1"].includes(u.hostname) && u.protocol.startsWith("http")) external.push(r.url());
  });
  return { errors, external };
}

async function overflowPx(page: Page) {
  return page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
}

test("journey: Desk, Reveal Monday, ticker, wallet example, back; nothing leaves localhost", async ({ page }) => {
  const { errors, external } = watch(page);
  await page.goto("/");
  await expect(page.getByTestId("board")).toHaveAttribute("data-revealed", "false");
  await expect(page.getByTestId("mode-banner")).toContainText("Replay");
  // Monday hidden: its columns are not in the DOM, and the open price of the NVDA case is not on screen.
  await expect(page.getByRole("columnheader", { name: /O_mon/ })).toHaveCount(0);
  await expect(page.getByTestId("board-row-NVDAx")).toBeVisible();

  await page.getByTestId("reveal-monday").click();
  await expect(page.getByTestId("board")).toHaveAttribute("data-revealed", "true");
  await expect(page.getByRole("columnheader", { name: /O_mon/ })).toBeVisible();
  await expect(page.getByTestId("hide-monday")).toBeVisible();

  // Every board figure has Verify; the pooled statistic shows its n.
  await expect(page.getByTestId("pooled-stat")).toContainText(/of\s*\d+/);
  expect(await page.getByTestId("verify-trigger").count()).toBeGreaterThan(10);

  await page.getByTestId("board-row-NVDAx").getByRole("link", { name: "NVDAx" }).click();
  await expect(page).toHaveURL(/\/t\/NVDAx/);
  await expect(page.getByTestId("weekend-table")).toBeVisible();

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: /wallet/i }).click();
  await expect(page).toHaveURL(/\/wallet/);
  await page.getByTestId("try-example").click();
  await expect(page.getByTestId("example-label")).toContainText("Example portfolio — not a real wallet");
  await expect(page.getByTestId("exposure-card")).toHaveCount(7);
  await expect(page.getByTestId("mint-flags").first()).toContainText(/pausable|permanent delegate|freeze/i);
  await expect(page.getByTestId("total-value")).not.toBeEmpty();
  await expect(page.getByTestId("disclaimer").first()).toBeVisible();

  expect(external, "requests that left localhost (fonts, APIs, trackers)").toEqual([]);
  expect(errors).toEqual([]);
});

test("pasted address: invalid is refused client-side, valid but unrecorded says the deployment runs on recorded data", async ({ page }) => {
  const { errors, external } = watch(page);
  // The unrecorded address answers 404 on purpose (the API says not_recorded): that is not a console error we count.
  await page.goto("/wallet");
  await page.getByTestId("address-input").fill("not-an-address");
  await page.getByTestId("address-input").press("Enter");
  await expect(page.getByText(/not a Solana address/i)).toBeVisible();

  await page.getByTestId("address-input").fill("11111111111111111111111111111111");
  await page.getByTestId("address-input").press("Enter");
  await expect(page.getByTestId("wallet-error")).toContainText(/recorded data/i);
  expect(external).toEqual([]);
  // Only the expected 404 of /api/wallet/<addr> may appear.
  expect(errors.filter((e) => !/HTTP 404 .*\/api\/wallet\/|Failed to load resource.*404/.test(e))).toEqual([]);
});

test("pasted pool address (B9 #4): says it is the NVDAx/USDC pool, not a wallet; no mismatch label; works with WALLET_RPC=off", async ({ page, request }) => {
  const { errors, external } = watch(page);
  // A pool of the recording (recognised without any RPC read).
  const pool = await recordedPool(request, "NVDAx");
  await page.goto(`/wallet?address=${pool}`);
  const notice = page.getByTestId("address-notice");
  await expect(notice).toBeVisible();
  await expect(notice).toHaveAttribute("data-kind", "program_account");
  await expect(notice).toContainText("This address is a program account, not a personal wallet");
  await expect(notice).toContainText(/NVDAx \/ USD[CT] pool on /);
  await expect(notice).toContainText("change with every swap");
  await expect(notice).toContainText("Paste a personal wallet");
  await expect(page.getByTestId("total-value")).toBeVisible();
  await expect(page.getByTestId("wallet-error")).toHaveCount(0);
  await expect(page.getByText(/mismatch/i)).toHaveCount(0);
  expect(external).toEqual([]);
  expect(errors).toEqual([]);
});

for (const path of ROUTES) {
  test(`${path}: CoinGecko attribution next to the data, legal notice, no console errors, no overflow`, async ({ page }) => {
    const { errors, external } = watch(page);
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    const attributions = page.getByTestId("attribution");
    expect(await attributions.count()).toBeGreaterThanOrEqual(1);
    for (const a of await attributions.all()) {
      const href = await a.getByRole("link").first().getAttribute("href");
      expect(href).toBeTruthy();
    }
    const cgLinks = await page.locator('[data-testid="attribution"][data-kind="onchain"] a, [data-testid="attribution"][data-kind="api"] a, [data-testid="attribution"][data-kind="price"] a').evaluateAll(
      (els) => els.map((e) => (e as HTMLAnchorElement).href),
    );
    expect(cgLinks.length).toBeGreaterThan(0);
    for (const h of cgLinks) expect(h).toMatch(CG_HOST);
    // Footer credit on every page.
    await expect(page.getByText("Powered by CoinGecko API").first()).toBeVisible();
    // Legal notice: fixed band visible with the full text.
    const band = page.getByRole("note", { name: "Legal notice" });
    await expect(band).toBeVisible();
    await expect(band).toContainText("Nothing here is financial advice");
    expect(await overflowPx(page)).toBeLessThanOrEqual(0);
    expect(external).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("the fixed legal band never covers the last line of content", async ({ page }) => {
  for (const path of ["/", "/t/NVDAx", "/wallet?example=1"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const r = await page.evaluate(() => {
      const band = document.querySelector('[aria-label="Legal notice"]')!.getBoundingClientRect();
      const footer = document.querySelector("body > footer")!.getBoundingClientRect();
      return { bandTop: band.top, footerBottom: footer.bottom };
    });
    expect(r.footerBottom, `${path}: footer bottom must be above the band`).toBeLessThanOrEqual(r.bandTop + 0.5);
  }
});

test("load budget: Desk, ticker and wallet are interactive in < 2 s with a warm server; first /api/board is measured", async ({ page, request }) => {
  const t0 = Date.now();
  const board = await request.get("/api/board");
  expect(board.status()).toBe(200);
  console.log(`first /api/board in this run: ${Date.now() - t0} ms (cold only if the server was just started)`);
  for (const path of ["/", "/t/NVDAx", "/wallet"]) {
    const start = Date.now();
    await page.goto(path, { waitUntil: "load" });
    const nav = await page.evaluate(() => {
      const n = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming;
      return { dcl: n.domContentLoadedEventEnd, load: n.loadEventEnd };
    });
    const total = Date.now() - start;
    console.log(`${path}: DOMContentLoaded ${Math.round(nav.dcl)} ms, load ${Math.round(nav.load)} ms, wall ${total} ms`);
    expect(nav.load, `${path} load`).toBeLessThan(2000);
  }
});

test.describe("390 x 844 phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });
  for (const path of ROUTES) {
    test(`${path}: no horizontal overflow, also with Monday revealed`, async ({ page }) => {
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      if (path === "/") await page.getByTestId("reveal-monday").click();
      expect(await overflowPx(page), `${path} overflows at 390 px`).toBeLessThanOrEqual(0);
    });
  }
});

test("wallet footer labels the data mode of the running server, not of the build", async ({ page }) => {
  await page.goto("/wallet?example=1");
  await expect(page.getByTestId("wallet-mode")).toContainText("recorded snapshot");
});

test("sizing: a loss limit gives, per position, the units that fit at P5 and at the worst weekend, verifiable and labelled", async ({ page }) => {
  const { errors, external } = watch(page);
  await page.goto("/wallet?example=1");
  const control = page.getByTestId("sizing-control");
  await expect(control).toContainText("historical, not a prediction");
  const input = page.getByTestId("loss-limit-input");
  await expect(input).toHaveValue(/^\d+$/);

  await input.fill("50");
  const blocks = page.getByTestId("sizing-block");
  expect(await blocks.count()).toBe(7);
  await expect(blocks.first()).toContainText("Units within a $50.00 weekend loss");
  await expect(blocks.first().getByTestId("stat-badge")).toBeVisible();
  // Two bases per position; at a $50 limit some recorded worst weekend is above it for a made-up holding.
  expect(await page.locator('[data-testid="sizing-line"][data-basis="p5"]').count()).toBe(7);
  expect(await page.locator('[data-testid="sizing-line"][data-basis="worst"][data-status="over"]').count()).toBeGreaterThan(0);
  // No imperative advice anywhere in the sizing blocks.
  for (const text of await blocks.allInnerTexts()) expect(text).not.toMatch(/\b(sell|buy|reduce|keep|you should)\b/i);
  // v3 #11: every capped line says whether the round-trip cost is in the figure; at $50 some tiers are measured.
  const capped = page.locator('[data-testid="sizing-line"]:not([data-cap="none"])');
  expect(await capped.count()).toBe(await capped.getByTestId("sizing-with-cost").count());
  const measured = page.locator('[data-testid="sizing-line"][data-cap="with_cost"]');
  expect(await measured.count()).toBeGreaterThan(0);
  await expect(measured.first()).toContainText("after costs");
  await expect(measured.first().getByTestId("sizing-with-cost")).toContainText("out at the Monday open");

  const nvda = page.locator('[data-testid="sizing-block"][data-ticker="NVDAx"]');
  await nvda.locator('[data-testid="sizing-line"][data-basis="p5"]').getByTestId("verify-trigger").click();
  const dialog = page.getByTestId("verify-dialog");
  await expect(dialog.getByTestId("verify-calculation")).toContainText("N = $50.00 / (");
  await expect(dialog).toContainText("not a recommendation");
  await page.keyboard.press("Escape");

  await input.fill("abc");
  await expect(control.getByRole("alert")).toContainText("positive dollar amount");
  await expect(blocks).toHaveCount(0);
  await expect(page.getByTestId("disclaimer").first()).toBeVisible();
  expect(external).toEqual([]);
  expect(errors).toEqual([]);
});

test("exit or hold: per position, the weekend cost for its size next to the Monday gap in dollars, with n, Verify and no advice", async ({ page }) => {
  const { errors, external } = watch(page);
  await page.goto("/wallet?example=1");
  const blocks = page.getByTestId("exit-or-hold");
  expect(await blocks.count()).toBe(7);
  for (const text of await blocks.allInnerTexts()) {
    expect(text).toContain("Cost of leaving now");
    expect(text).toContain("Monday gap if held");
    expect(text).toContain("historical, not a prediction");
    expect(text).toContain("not a recommendation");
    expect(text).not.toMatch(/\b(you should|should|reduce|keep|best)\b/i);
  }
  // Each side either has a figure with a Verify and n, or says there is not enough data; never a made-up number.
  for (const side of await page.getByTestId("exit-side").all()) {
    const status = await side.getAttribute("data-status");
    if (status === "no_data") await expect(side.getByTestId("exit-no-data")).toContainText("not enough weekend trades at this size");
    else {
      await expect(side.getByTestId("stat-badge")).toBeVisible();
      await expect(side.getByTestId("verify-trigger")).toBeVisible();
    }
  }
  // The example keeps one position (SPYx) in a size tier with no measurable weekend trades: the tool says so.
  expect(await page.locator('[data-testid="exit-side"][data-status="no_data"]').count()).toBeGreaterThan(0);
  // A position whose cost is resolved (not "no data", not below what trades can resolve) shows the V × cost calculation.
  const first = page.locator('[data-testid="exit-side"][data-status="ok"]').first();
  if ((await first.count()) > 0) {
    await first.getByTestId("verify-trigger").click();
    const dialog = page.getByTestId("verify-dialog");
    await expect(dialog.getByTestId("verify-calculation")).toContainText("×");
    await expect(dialog).toContainText("not a recommendation");
    await page.keyboard.press("Escape");
  }
  expect(external).toEqual([]);
  expect(errors).toEqual([]);
});

test("methodology: /methodology answers 200 with every section, and is linked from the header, the footer and every Verify dialog", async ({ page, request }) => {
  const res = await request.get("/methodology");
  expect(res.status()).toBe(200);

  const { errors, external } = watch(page);
  await page.goto("/methodology");
  for (const id of ["metrics", "pools", "exclusions", "extreme-events", "statistics", "costs", "limitations", "sources"]) {
    await expect(page.getByTestId(`methodology-${id}`)).toBeVisible();
  }
  // Counts come from the snapshot: the default criterion table has a numeric "All" row and the snapshot line its date.
  await expect(page.getByTestId("methodology-snapshot")).toContainText(/20\d\d-\d\d-\d\d/);
  await expect(page.getByTestId("methodology-exclusions")).toContainText(/\d+ usable, \d+ excluded/);
  await expect(page.getByTestId("methodology-check")).toContainText(/npm run verify-snapshot/);
  const bounds = page.getByTestId("survivorship-bounds");
  await expect(bounds).toContainText(/\d+ of the \d+ excluded ticker-weekends/);
  await expect(bounds).toContainText("Not bounded");
  await expect(page.getByTestId("disclaimer").first()).toBeVisible();

  // Header: next to Desk and Wallet, marked as the current page.
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(nav.getByRole("link")).toHaveText(["Desk", "Wallet", "Methodology"]);
  await expect(nav.getByRole("link", { name: "Methodology" })).toHaveAttribute("aria-current", "page");

  // Footer, from another page.
  await page.goto("/wallet");
  await page.getByTestId("footer-methodology").click();
  await expect(page).toHaveURL(/\/methodology$/);

  // Every Verify dialog: a figure on the Desk and one on a ticker page.
  for (const path of ["/", "/t/NVDAx"]) {
    await page.goto(path);
    await page.getByTestId("verify-trigger").first().click();
    const link = page.getByTestId("verify-dialog").getByTestId("verify-methodology");
    await expect(link).toHaveAttribute("href", /^\/methodology#/);
    await link.click();
    await expect(page).toHaveURL(/\/methodology#/);
    await expect(page.getByTestId("verify-dialog")).toHaveCount(0);
  }
  expect(external).toEqual([]);
  expect(errors).toEqual([]);
});

test("security headers: CSP with frame-ancestors, nosniff, Referrer-Policy on pages and API routes", async ({ request }) => {
  for (const path of ["/", "/wallet", "/api/board"]) {
    const res = await request.get(path);
    const h = res.headers();
    expect(h["content-security-policy"], path).toContain("frame-ancestors 'none'");
    expect(h["content-security-policy"], path).toContain("default-src 'self'");
    expect(h["x-content-type-options"], path).toBe("nosniff");
    expect(h["referrer-policy"], path).toBe("strict-origin-when-cross-origin");
    expect(h["x-frame-options"], path).toBe("DENY");
  }
});
