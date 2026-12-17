import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDataSource, resetDataSource } from "@/lib/data/source";
import { GET } from "@/app/api/wallet/[address]/route";
import { resetWalletLimits } from "@/lib/wallet/limits";
import { SAMPLE_DIR, SAMPLE_WALLET } from "./samples";

const saved = { DATA_MODE: process.env.DATA_MODE, SNAPSHOT_DIR: process.env.SNAPSHOT_DIR, WALLET_RPC: process.env.WALLET_RPC };

function call(address: string) {
  return GET(new Request(`http://localhost/api/wallet/${encodeURIComponent(address)}`), { params: Promise.resolve({ address }) });
}

beforeAll(() => {
  // Snapshot mode over the samples: no key, no RPC, no network.
  process.env.DATA_MODE = "snapshot";
  process.env.SNAPSHOT_DIR = SAMPLE_DIR;
  process.env.WALLET_RPC = "off";
  resetDataSource();
  resetWalletLimits();
});

afterAll(() => {
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  resetDataSource();
});

describe("GET /api/wallet/[address]", () => {
  it("200 with positions, receipts and the mode", async () => {
    const res = await call(SAMPLE_WALLET);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, max-age=30");
    const body = await res.json();
    expect(body.address).toBe(SAMPLE_WALLET);
    expect(body.positions).toHaveLength(7);
    expect(body.mode).toMatchObject({ requested: "snapshot", effective: "snapshot", snapshot_date: "2026-12-03", solana_rpc: "none" });
    expect(body.valuation).toMatch(/never uiAmount × price/);
    expect(body.receipts.length).toBeGreaterThan(0);
  });

  it("400 for an invalid address, before touching the data source", async () => {
    resetDataSource();
    for (const bad of ["abc", "../../etc/passwd", "0".repeat(44), "<script>"]) {
      const res = await call(bad);
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toBe("invalid_address");
      expect(JSON.stringify(body)).not.toContain("script");
    }
    // No data source was even created for the invalid requests.
    const g = globalThis as Record<symbol, unknown>;
    expect(g[Symbol.for("weekend-gap.data-source")]).toBeUndefined();
  });

  it("404 for a valid address that is not recorded (snapshot mode)", async () => {
    const res = await call("11111111111111111111111111111111");
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe("not_recorded");
    expect(body.issues.every((i: { reason: string }) => i.reason === "not_in_snapshot")).toBe(true);
  });

  it("503 without the error message when every source throws", async () => {
    const ds = getDataSource();
    const spy = vi.spyOn(ds, "cg").mockImplementation(() => {
      throw new Error("boom https://secret.example/?api-key=x");
    });
    const rpc = vi.spyOn(ds, "rpc").mockImplementation(() => {
      throw new Error("boom");
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // Errors inside the sources are caught per source and reduced to reason codes: "nothing answered" → 503.
    const res = await call(SAMPLE_WALLET);
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).not.toContain("secret");
    expect(JSON.parse(text)).toMatchObject({ error: "unavailable" });
    expect(JSON.parse(text).issues.every((i: { reason: string }) => i.reason === "unexpected_error")).toBe(true);
    spy.mockRestore();
    rpc.mockRestore();
    log.mockRestore();
  });
});
