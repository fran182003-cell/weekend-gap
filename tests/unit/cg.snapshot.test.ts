import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { sha256Hex } from "@/lib/cg/hash";
import {
  loadSnapshot,
  resolveSnapshotDir,
  SnapshotError,
  SnapshotIntegrityError,
  SnapshotWriter,
  type SnapshotManifest,
} from "@/lib/data/snapshot";
import { MINT_SLOT, OHLCV_BEFORE, ohlcvReq, SAMPLE_DIR, sampleEntry, sampleRaw } from "./samples";

const TSLA_MINT = "XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB";
const RPC_MINT_PARAMS = [TSLA_MINT, { encoding: "jsonParsed", commitment: "confirmed" }];

const tmpDirs: string[] = [];
function tmp(): string {
  const d = mkdtempSync(join(tmpdir(), "wg-snap-"));
  tmpDirs.push(d);
  return d;
}
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop()!, { recursive: true, force: true });
});

describe("loadSnapshot on the samples", () => {
  const snap = loadSnapshot(SAMPLE_DIR);

  it("reads every saved response with its manifest data", () => {
    expect(snap.entries.length).toBeGreaterThan(20);
    expect(snap.entries.every((e) => e.file && e.encoding === "identity")).toBe(true);
    expect(snap.date).toBe("2026-12-03");
  });

  it("finds a CoinGecko response by request, whatever the param order or types, and hashes it", () => {
    const p = ohlcvReq.params as Record<string, unknown>;
    const req = { endpoint: ohlcvReq.endpoint, params: Object.fromEntries(Object.entries(p).reverse().map(([k, v]) => [k, String(v)])) };
    const hit = snap.lookup<{ data: { attributes: { ohlcv_list: number[][] } } }>("coingecko", req.endpoint, req.params);
    expect(hit).not.toBeNull();
    expect(hit!.entry.id).toBe("ohlcv");
    expect(hit!.data.data.attributes.ohlcv_list[0][0]).toBe(OHLCV_BEFORE);
    expect(hit!.receipt).toMatchObject({
      source: "coingecko",
      endpoint: req.endpoint,
      sha256: sampleEntry("ohlcv").sha256,
      origin: "snapshot",
      snapshot_date: "2026-12-03",
      file: "cg/ohlcv.json",
      status: 200,
    });
    expect(snap.findCg({ ...req, params: { ...req.params, aggregate: 15 } })).toBeUndefined();
  });

  it("reads a recorded Solana RPC call with method, params and slot (change 2)", () => {
    const hit = snap.lookup<{ result: { value: { owner: string } } }>("solana-rpc", "getAccountInfo", RPC_MINT_PARAMS);
    expect(hit).not.toBeNull();
    expect(hit!.data.result.value.owner).toBe("TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb");
    expect(hit!.receipt).toMatchObject({
      source: "solana-rpc",
      endpoint: "getAccountInfo",
      params: { method: "getAccountInfo", params: RPC_MINT_PARAMS },
      slot: MINT_SLOT,
      via: "sample",
      sha256: sampleEntry("mint-TSLAx").sha256,
      origin: "snapshot",
    });
    expect(snap.findRpc("getAccountInfo", [TSLA_MINT, { encoding: "base64" }])).toBeUndefined();
  });

  it("verify() rechecks every hash of the samples", () => {
    const report = snap.verify();
    expect(report.failed).toEqual([]);
    expect(report.checked).toBe(snap.entries.length);
  });
});

describe("SnapshotWriter + loadSnapshot (format 1, gzip bodies)", () => {
  const ohlcvName = "ohlcv";
  const ohlcv = sampleEntry(ohlcvName);
  const rpcName = "mint-TSLAx";

  function writeSample(dir: string) {
    const w = new SnapshotWriter(dir, { snapshotDate: "2026-12-04", generator: "test", now: () => new Date("2026-12-04T10:00:00Z") });
    const cg = w.put(
      { source: "coingecko", endpoint: ohlcv.endpoint, params: ohlcv.params, body: sampleRaw(ohlcvName), fetched_at: ohlcv.fetched_at, status: 200, meta: { ticker: "TSLAx", weekend: "2026-11-21" } },
      { gzip: true },
    );
    const rpc = w.put({
      source: "solana-rpc",
      endpoint: "getAccountInfo",
      params: RPC_MINT_PARAMS,
      body: sampleRaw(rpcName),
      fetched_at: sampleEntry(rpcName).fetched_at,
      status: 200,
      via: "api.mainnet-beta.solana.com",
    });
    w.save();
    return { w, cg, rpc };
  }

  it("stores gzip bodies with the sha256 and size of the uncompressed body", () => {
    const dir = tmp();
    const { cg } = writeSample(dir);
    expect(cg.encoding).toBe("gzip");
    expect(cg.file.startsWith("cg/") && cg.file.endsWith(".json.gz")).toBe(true);
    expect(cg.sha256).toBe(ohlcv.sha256); // same hash as the plain recording
    expect(cg.bytes).toBe(ohlcv.bytes);
    const stored = readFileSync(join(dir, cg.file));
    expect(cg.stored_bytes).toBe(stored.byteLength);
    expect(stored.byteLength).toBeLessThan(ohlcv.bytes / 2);
    expect(sha256Hex(gunzipSync(stored))).toBe(ohlcv.sha256);
  });

  it("round-trips: lookup returns the same data and receipt hash as the original recording", () => {
    const dir = tmp();
    writeSample(dir);
    const snap = loadSnapshot(dir);
    expect(snap.date).toBe("2026-12-04");
    const hit = snap.lookup<unknown>("coingecko", ohlcv.endpoint, ohlcv.params);
    expect(hit!.body).toBe(sampleRaw(ohlcvName));
    expect(hit!.receipt.sha256).toBe(ohlcv.sha256);
    expect(hit!.receipt.snapshot_date).toBe("2026-12-04");
    expect(hit!.entry.meta).toEqual({ ticker: "TSLAx", weekend: "2026-11-21" });
    const rpc = snap.lookup("solana-rpc", "getAccountInfo", RPC_MINT_PARAMS);
    expect(rpc!.entry.method).toBe("getAccountInfo");
    expect(rpc!.entry.slot).toBe(MINT_SLOT); // taken from the body when writing
    expect(rpc!.receipt.slot).toBe(MINT_SLOT);
    expect(snap.verify().failed).toEqual([]);
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as SnapshotManifest;
    expect(manifest.format).toBe(1);
    expect(manifest.entries.map((e) => e.id)).toEqual([...manifest.entries.map((e) => e.id)].sort());
  });

  it("is idempotent and resumable: reopening knows what is recorded; re-putting replaces, not duplicates", () => {
    const dir = tmp();
    const { cg } = writeSample(dir);
    const w2 = new SnapshotWriter(dir, { snapshotDate: "2026-12-04" });
    expect(w2.has("coingecko", ohlcv.endpoint, { ...(ohlcv.params as Record<string, unknown>), limit: "1000" })).toBe(true);
    expect(w2.has("coingecko", ohlcv.endpoint, { ...(ohlcv.params as Record<string, unknown>), limit: 500 })).toBe(false);
    const again = w2.put({ source: "coingecko", endpoint: ohlcv.endpoint, params: ohlcv.params, body: sampleRaw(ohlcvName), fetched_at: "2026-12-04T11:00:00Z", status: 200 }, { gzip: true });
    w2.save();
    expect(again.id).toBe(cg.id);
    expect(loadSnapshot(dir).entries).toHaveLength(2);
    expect(() =>
      w2.put({ source: "coingecko", endpoint: "/rwas/list", params: {}, body: "{}", fetched_at: "2026-12-04T11:00:00Z", status: 200 }, { id: cg.id }),
    ).toThrow(SnapshotError);
  });

  it("detects tampering (attack: an edited body keeps its old hash)", () => {
    const dir = tmp();
    const { cg } = writeSample(dir);
    const body = sampleRaw(ohlcvName).replace("100.25", "900.25");
    writeFileSync(join(dir, cg.file), body); // plain text where gzip is expected, and different content
    const snap = loadSnapshot(dir);
    expect(snap.verify().failed.map((f) => f.id)).toEqual([cg.id]);
    expect(() => snap.lookup("coingecko", ohlcv.endpoint, ohlcv.params)).toThrow(SnapshotError);

    const dir2 = tmp();
    const { cg: cg2 } = writeSample(dir2);
    const manifest = JSON.parse(readFileSync(join(dir2, "manifest.json"), "utf8")) as SnapshotManifest;
    manifest.entries.find((e) => e.id === cg2.id)!.sha256 = "0".repeat(64);
    writeFileSync(join(dir2, "manifest.json"), JSON.stringify(manifest));
    expect(() => loadSnapshot(dir2).lookup("coingecko", ohlcv.endpoint, ohlcv.params)).toThrow(SnapshotIntegrityError);
  });

  it("refuses manifest paths that escape the snapshot directory (attack: ../)", () => {
    const dir = tmp();
    writeSample(dir);
    const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as SnapshotManifest;
    manifest.entries[0].file = "../../etc/passwd";
    writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest));
    const snap = loadSnapshot(dir);
    expect(() => snap.readBody(snap.entries[0])).toThrow(SnapshotError);
    expect(snap.verify().failed).toHaveLength(1);
  });
});

describe("resolveSnapshotDir", () => {
  function makeSnap(root: string, name: string) {
    new SnapshotWriter(join(root, name), { snapshotDate: name }).save();
  }

  it("follows a directory, a symlink, a pointer file, or picks the newest dated snapshot", () => {
    const root = tmp();
    makeSnap(root, "2026-12-04");
    makeSnap(root, "2026-12-11");
    // No `latest`: newest dated directory.
    expect(resolveSnapshotDir("latest", root)).toBe(join(root, "2026-12-11"));
    // Pointer file.
    writeFileSync(join(root, "latest"), "2026-12-04\n");
    expect(resolveSnapshotDir("latest", root)).toBe(join(root, "2026-12-04"));
    rmSync(join(root, "latest"));
    // Symlink.
    symlinkSync(join(root, "2026-12-04"), join(root, "latest"));
    expect(resolveSnapshotDir(join(root, "latest"))).toBe(join(root, "latest"));
    // Explicit directory, and nothing found.
    expect(resolveSnapshotDir(join(root, "2026-12-11"))).toBe(join(root, "2026-12-11"));
    expect(resolveSnapshotDir(join(root, "missing"))).toBeNull();
  });

  it("ignores a pointer file that tries to leave the directory", () => {
    const root = tmp();
    mkdirSync(join(root, "snap"));
    writeFileSync(join(root, "snap", "latest"), "../../etc");
    expect(resolveSnapshotDir(join(root, "snap", "latest"))).toBeNull();
  });
});
