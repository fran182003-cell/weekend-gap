// The app as cloned: no recording, no key, no network. Every page answers 200 and says how to record the data.
import { expect, test } from "@playwright/test";

import { RECORDED } from "./recording";

test.skip(RECORDED, "a recording exists: the other specs cover the app");

for (const path of ["/", "/t/NVDAx", "/wallet", "/methodology"]) {
  test(`${path} explains how to record the data, with no console error and no external request`, async ({ page }) => {
    const errors: string[] = [];
    const external: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => {
      if (m.type() === "error" && !/Failed to load resource/.test(m.text())) errors.push(m.text());
    });
    page.on("request", (r) => {
      const u = new URL(r.url());
      if (u.protocol.startsWith("http") && !["localhost", "127.0.0.1"].includes(u.hostname)) external.push(r.url());
    });
    const res = await page.goto(path);
    expect(res!.status()).toBe(200);
    await expect(page.getByTestId("no-recording").first()).toContainText("npm run snapshot");
    await expect(page.getByTestId("disclaimer").first()).toBeVisible();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  });
}

test("the API says there is no recording instead of failing", async ({ request }) => {
  const board = await request.get("/api/board");
  expect(board.status()).toBe(503);
  expect(await board.json()).toMatchObject({ error: "no_snapshot" });
  const health = await request.get("/api/health");
  expect(health.status()).toBe(503); // up, with nothing to serve yet
});
