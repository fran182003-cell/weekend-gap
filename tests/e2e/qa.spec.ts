// QA by agents (/qa): routes, invalid inputs. Only runs with QA_OUT defined; writes JSON evidence there.
import { expect, test, type Page } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { NEEDS_RECORDING, RECORDED, recordedPool } from "./recording";

test.skip(!RECORDED, NEEDS_RECORDING);


const OUT = process.env.QA_OUT;
test.skip(!OUT, "QA_OUT not set");

const ROUTES = ["/", "/t/TSLAx", "/t/SPYx", "/t/NVDAx", "/t/AAPLx", "/t/GOOGLx", "/t/MSTRx", "/t/CRCLx", "/wallet", "/wallet?example=1", "/methodology", "/no-existe-qa"];
const results: Record<string, unknown>[] = [];
const flush = () => OUT && writeFileSync(OUT, JSON.stringify(results, null, 2));

function watch(page: Page) {
  const bad: string[] = [];
  page.on("pageerror", (e) => bad.push("pageerror: " + e.message));
  page.on("console", (m) => m.type() === "error" && bad.push("console: " + m.text()));
  page.on("requestfailed", (r) => bad.push(`requestfailed: ${r.url()} ${r.failure()?.errorText}`));
  page.on("response", (r) => r.status() >= 400 && bad.push(`http ${r.status()}: ${r.url()}`));
  return bad;
}

test.describe.configure({ mode: "serial" });

for (const route of ROUTES) {
  test(`route ${route}`, async ({ page, request, baseURL }) => {
    const bad = watch(page);
    const resp = await page.goto(route);
    await page.waitForLoadState("networkidle");
    const status = resp?.status();
    const hrefs = await page.$$eval("a[href]", (as) => [...new Set(as.map((a) => a.getAttribute("href")!))]);
    const internal = hrefs.filter((h) => h.startsWith("/") && !h.startsWith("//"));
    const external = hrefs.filter((h) => /^https?:/.test(h));
    const broken: string[] = [];
    for (const h of internal) {
      const r = await request.get(new URL(h, baseURL).toString());
      if (r.status() >= 400) broken.push(`${h} -> ${r.status()}`);
    }
    const text = (await page.locator("body").innerText()).slice(0, 300).replace(/\s+/g, " ");
    const dark = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    const is404 = route === "/no-existe-qa";
    const errs = is404 ? bad.filter((b) => !/http 404: .*no-existe-qa|Failed to load resource.*404/.test(b)) : bad;
    results.push({ kind: "route", route, status, errors: errs, rawErrors: bad, internal: internal.length, broken, external, bodyBg: dark, text, deskLink: internal.includes("/") });
    flush();
    expect(status).toBe(is404 ? 404 : 200);
    expect(errs).toEqual([]);
    expect(broken).toEqual([]);
  });
}

test("api routes", async ({ request }) => {
  for (const p of ["/api/health", "/api/board", "/api/live?obs=sun19", "/api/ticker/NVDAx"]) {
    const r = await request.get(p);
    const body = await r.text();
    let json = true;
    try { JSON.parse(body); } catch { json = false; }
    results.push({ kind: "api", route: p, status: r.status(), json, hasKey: /CG-/.test(body), snippet: body.slice(0, 160) });
  }
  flush();
});

test("invalid ticket sizes", async ({ page }) => {
  const bad = watch(page);
  await page.goto("/t/NVDAx");
  const size = page.getByTestId("ticket-size");
  for (const v of ["-100", "0", "abc"]) {
    await size.fill(v);
    const help = await page.locator("#ticket-size-help").innerText();
    const cost = await page.getByTestId("ticket-cost").count();
    const invalid = await size.getAttribute("aria-invalid");
    results.push({ kind: "ticket", input: v, help, costBoxes: cost, ariaInvalid: invalid, errors: [...bad] });
  }
  await size.fill("500");
  const help = await page.locator("#ticket-size-help").innerText();
  const cost = await page.getByTestId("ticket-cost").count();
  results.push({ kind: "ticket", input: "500 (after invalid)", help, costBoxes: cost, errors: [...bad] });
  flush();
  expect(cost).toBe(1);
  expect(bad).toEqual([]);
});

test("invalid wallet addresses", async ({ page, request }) => {
  const bad = watch(page);
  await page.goto("/wallet");
  const input = page.getByTestId("address-input");
  await input.fill("hola");
  await input.press("Enter");
  const err1 = await page.getByRole("alert").filter({ hasText: /./ }).allInnerTexts();
  await input.fill(await recordedPool(request, "NVDAx"));
  await input.press("Enter");
  await page.waitForTimeout(1500);
  const notice = await page.getByTestId("address-notice").allInnerTexts();
  const body = await page.locator("body").innerText();
  const alive = await input.isVisible();
  results.push({ kind: "wallet", hola: err1, notice, mismatch: /mismatch/i.test(body), alive, errors: bad });
  flush();
  expect(err1.join(" ")).toMatch(/not a Solana address/i);
  expect(/mismatch/i.test(body)).toBe(false);
  expect(alive).toBe(true);
});
