/**
 * /methodology figures on a recording. The page must not carry hand-typed counts: `buildMethodology` has to agree with the
 * API builder (`buildBoard`, the source of the Desk) and with its own invariants, whatever the recording holds. Skipped
 * until `npm run snapshot` has written one (the repository has no data).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { NAV_LINKS } from "@/components/SiteNav";
import { buildBoard } from "@/lib/api/build";
import { buildMethodology, type MethodologyModel } from "@/lib/api/methodology";
import { loadSnapshot } from "@/lib/data/snapshot";
import { DataSource } from "@/lib/data/source";
import { RECORDING } from "./raw-data";

describe.skipIf(!RECORDING)("methodology figures from the snapshot", () => {
  let model: MethodologyModel;
  const snap = RECORDING ? loadSnapshot(RECORDING) : null;

  it("builds", async () => {
    model = await buildMethodology(snap!);
    expect(model.snapshot.date).toBe(snap!.date);
    expect(model.snapshot.weekends).toBeGreaterThan(0);
    expect(model.snapshot.manifestSha256).toMatch(/^[0-9a-f]{64}$/);
  }, 120_000);

  it("exclusion counts add up", () => {
    const x = model.exclusions;
    expect(x.usable + x.excluded + x.pending).toBe(x.listed);
    expect(x.combos.reduce((a, c) => a + c.count, 0)).toBe(x.excluded);
    expect(x.byYear.reduce((a, y) => a + y.listed, 0)).toBe(x.listed);
    expect(x.byYear.reduce((a, y) => a + y.n, 0)).toBe(x.usable);
    expect(x.maxUsableRatio?.value).toBeLessThan(2);
  });

  it("agrees with /api/board for every observation time (default and strict, with and without extreme events)", async () => {
    const status = new DataSource({ mode: "snapshot", client: null, snapshot: snap!, rpc: null }).status();
    for (const c of model.criteria) {
      const res = await buildBoard({ status, snapshot: snap! }, { weekend: null, obs: c.obs });
      expect(res.ok).toBe(true);
      if (!res.ok) return;
      const agg = res.body.stats.aggregate;
      expect(c.all.defaultUsable).toBe(agg.default.all.n);
      expect(c.all.defaultExcluded).toBe(agg.default.all.nExcluded);
      expect(c.all.strictUsable).toBe(agg.strict.all.n);
      expect(c.all.strictExcluded).toBe(agg.strict.all.nExcluded);
      expect(c.all.differ).toBe(agg.comparison.changed.length);
      expect(c.all.defaultFallback).toBe(agg.default.all.nFallbackPool);
      for (const r of c.rows) {
        expect(r.defaultUsable).toBe(res.body.stats.by_ticker[r.ticker].all.n);
        expect(r.p5Default).toBe(res.body.stats.by_ticker[r.ticker].all.g?.p5 ?? null);
      }
      if (c.obs === "sun19") {
        expect(model.aggregate.n).toBe(agg.default.all.n);
        expect(model.aggregate.aboveWeekend).toEqual(agg.default.all.mondayAboveWeekend);
        expect(model.extreme?.aggregateWithout.n).toBe(agg.default.withoutExtreme.n);
        expect(model.extreme?.tickerWithout.n).toBe(res.body.stats.by_ticker.NVDAx.withoutExtreme.n);
      }
    }
  }, 300_000);

  it("extreme event: all − without = flagged weekends", () => {
    const e = model.extreme;
    if (!e) return; // the recording does not cover the flagged weekend
    expect(e.aggregateAll.n - e.aggregateWithout.n).toBe(e.events.length);
    expect(e.tickerAll.n - e.tickerWithout.n).toBe(e.events.filter((x) => x.ticker === e.ticker).length);
  });

  it("survivorship bounds are consistent with the totals", () => {
    const sv = model.survivorship;
    expect(sv.rescueAll.n).toBe(model.exclusions.usable);
    expect(sv.rescueAll.excluded).toBe(model.exclusions.excluded);
    expect(sv.rescueAll.rescuable).toBe(sv.rescue.reduce((a, r) => a + r.rescuable, 0));
    expect(sv.rescueAll.p5).toBeCloseTo(model.aggregate.gP5!, 12);
    for (let i = 1; i < sv.thresholds.length; i++) expect(sv.thresholds[i].n).toBeLessThanOrEqual(sv.thresholds[i - 1].n);
    for (const r of [...sv.rescue, sv.rescueAll]) {
      expect(r.rescuable).toBeLessThanOrEqual(r.excluded);
      if (r.p5 === null) continue;
      expect(r.p5Low!).toBeLessThanOrEqual(r.p5 + 1e-15);
      expect(r.p5High!).toBeGreaterThanOrEqual(r.p5 - 1e-15);
    }
  });

  it("cost totals come from trades.json", () => {
    const c = model.cost;
    expect(c.available).toBe(true);
    const raw = JSON.parse(readFileSync(`${RECORDING}/trades.json`, "utf8")) as { entries: Record<string, { windows: Record<string, unknown> }> };
    const windows = Object.values(raw.entries).reduce((a, e) => a + Object.keys(e.windows).length, 0);
    expect(c.windows).toBe(windows);
    expect(c.rows.map((r) => r.ticker)).toEqual(model.snapshot.tickers);
  });
});

describe("methodology is reachable", () => {
  it("is in the main navigation next to Desk and Wallet", () => {
    expect(NAV_LINKS.map((l) => l.href)).toEqual(["/", "/wallet", "/methodology"]);
  });
});
