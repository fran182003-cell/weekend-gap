// Weekend ticket (B2) and the observed trading cost next to r. Runs against the recorded snapshot (no key).
import { expect, test } from "@playwright/test";
import { openFolds } from "./open-folds";
import { readFile } from "node:fs/promises";
import { NEEDS_RECORDING, RECORDED } from "./recording";

test.skip(!RECORDED, NEEDS_RECORDING);


test.beforeEach(async ({ page }) => {
  await openFolds(page);
});

test("ticker page: ticket with cost, risk in dollars above the result, Reveal Monday settles it, JSON export with receipts", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  await page.goto("/t/NVDAx");
  const ticket = page.getByTestId("ticket");
  await expect(ticket).toBeVisible();
  await expect(ticket).toContainText("Paper only");

  // Cost: a number with its origin and n, or "not enough trades"; never an empty box.
  const entry = page.getByTestId("ticket-cost-entry");
  await expect(entry).toContainText(/\d\.\d{3}%|below what trades can resolve|not enough trades/);
  await expect(entry).toContainText(/n = \d+|only \d+ weekends|no weekend had enough/);

  // The risk card sits above the historical result.
  const risk = await page.getByTestId("ticket-risk").boundingBox();
  const history = await page.getByTestId("ticket-history").boundingBox();
  expect(risk && history && risk.y < history.y).toBe(true);
  await expect(page.getByTestId("ticket-risk")).toContainText(/Worst recorded weekend: 20\d\d-\d\d-\d\d/);
  await expect(page.getByTestId("ticket-risk")).toContainText("n =");
  expect(await page.locator('[data-testid^="band-"]').count()).toBe(4);
  await expect(page.locator('[data-testid^="band-"][data-current="true"]')).toHaveCount(1);

  // Risk Verify opens with its calculation.
  const trigger = page.getByTestId("ticket-risk").getByTestId("verify-trigger").first();
  await trigger.click();
  await expect(page.locator("dialog[open]").getByTestId("verify-calculation")).toContainText(/P5 over \d+ weekends/);
  await page.keyboard.press("Escape");

  // Monday is hidden until revealed; the ticket is committed first.
  await expect(page.getByTestId("ticket-settlement")).toHaveCount(0);
  await page.getByTestId("ticket-reveal-monday").click();
  await expect(page.getByTestId("ticket-settlement")).toBeVisible();
  await expect(page.getByTestId("settle-gross")).toContainText("%");
  await expect(page.getByTestId("settle-net")).toContainText(/%|not enough trades/);

  // Export: the ticket, its hash, the settlement and the receipts.
  await expect(page.getByTestId("ticket-digest")).not.toHaveText("…");
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("ticket-export").click()]);
  expect(download.suggestedFilename()).toMatch(/^weekend-gap-ticket-NVDAx-2026-\d\d-\d\d-(buy|sell)\.json$/);
  const file = JSON.parse(await readFile((await download.path())!, "utf8"));
  expect(file.ticket.schema).toBe("weekend-gap.ticket/1");
  expect(file.ticket_sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(file.settlement.status).toMatch(/settled|not_enough_trades/);
  expect(file.receipts.length).toBeGreaterThan(0);
  for (const r of file.receipts) expect(r.sha256).toMatch(/^[0-9a-f]{64}$/);
  expect(JSON.stringify(file.ticket)).not.toContain("o_mon"); // the ticket itself holds no Monday price
  expect(file.ticket).not.toHaveProperty("settlement");
  expect(errors).toEqual([]);
});

test("ticket: a size without trades says 'not enough trades' and never shows a made-up net; changing it hides Monday again", async ({ page }) => {
  await page.goto("/t/TSLAx");
  await page.getByTestId("ticket-size").fill("100000");
  await expect(page.getByTestId("ticket-cost-entry")).toContainText("not enough trades");
  await expect(page.getByTestId("ticket-cost")).toContainText("larger");
  await page.getByTestId("ticket-reveal-monday").click();
  await expect(page.getByTestId("settle-net")).toContainText("not enough trades");
  await expect(page.getByTestId("settle-gross")).toContainText("%");
  await page.getByTestId("ticket-side-sell").click();
  await expect(page.getByTestId("ticket-settlement")).toHaveCount(0);
  await page.getByTestId("ticket-size").fill("nope");
  await expect(page.getByTestId("ticket-cost")).toHaveCount(0);
  await expect(page.locator("#ticket-size-help")).toContainText("Enter an amount");
});

test("ticker page: statistics show the cost by size with Verify and the result after cost; the history table has costs", async ({ page }) => {
  await page.goto("/t/TSLAx");
  const card = page.getByTestId("card-cost");
  await expect(card).toBeVisible();
  await expect(card.getByTestId("cost-card-0-1k")).toContainText(/\d\.\d{3}%|below what trades can resolve/);
  await expect(card.getByTestId("cost-card-25k+")).toContainText("not enough trades");
  for (const f of await card.getByTestId("figure").all()) await expect(f.getByTestId("verify-trigger")).toHaveCount(1);
  const first = page.getByTestId("weekend-row").first().getByTestId("cost-tiers");
  await expect(first).toBeVisible();
});

test("Desk: m, g and r in plain words; after Reveal Monday each row shows r after cost by size, with n and Verify", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("plain-words")).toContainText("What the weekend trader gets");
  await page.getByTestId("reveal-monday").click();
  const row = page.getByTestId("board-row-TSLAx");
  const tiers = row.getByTestId("cost-tiers");
  await expect(tiers).toBeVisible();
  await expect(tiers).toContainText("after observed cost");
  await page.getByTestId("cost-toggle-TSLAx").click();
  const detail = page.locator("#cost-detail-TSLAx");
  await expect(detail.getByTestId("cost-tier-0-1k")).toContainText(/\d\.\d{3}%|below what trades can resolve|not enough trades/);
  await expect(detail.getByTestId("cost-tier-25k+")).toContainText("not enough trades");
  const verify = detail.getByTestId("cost-tier-0-1k").getByTestId("verify-trigger");
  if (await verify.count()) {
    await verify.first().click();
    await expect(page.locator("dialog[open]")).toContainText(/c_entry|cost/);
  }
});
