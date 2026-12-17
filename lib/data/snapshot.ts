// Recorded snapshot of real API / RPC responses (D3, RX5, change 2).
//
// Layout of a snapshot directory (`data/snapshot/<YYYY-MM-DD>/`):
//   manifest.json                      SnapshotManifest (format 1), one entry per recorded response
//   cg/<id>.json | cg/<id>.json.gz     CoinGecko bodies, verbatim (gzip allowed to stay under 20 MB)
//   rpc/<id>.json[.gz]                 Solana RPC bodies (method, params, slot in the manifest)
//   jupiter/<id>.json[.gz]             Jupiter quotes (block B)
//
// `sha256` and `bytes` are always those of the *uncompressed* body as received, so a receipt is the same whether the
// body is stored plain or gzipped, and `verify()` recomputes it after decompressing.
//
// Snapshots are recorded locally by `npm run snapshot` and never committed (data/README.md).
//
// No secrets here (and scripts import it under plain tsx), so this module is not marked server-only; it uses
// node:fs, so it can only run on the server or in scripts anyway.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { LRUCache } from "lru-cache";

import type { CgRequest } from "../cg/endpoints";
import { byteLength, sha256Hex } from "../cg/hash";
import { requestKey, type Receipt, type ReceiptSource } from "../cg/receipt";

export const SNAPSHOT_FORMAT = 1;

export type BodyEncoding = "identity" | "gzip";

export type EntryMeta = Record<string, string | number | boolean | null>;

/** An entry of a raw snapshot: its body is stored in `file`. */
export type StoredEntry = SnapshotEntry & { file: string; encoding: BodyEncoding };

export interface SnapshotEntry {
  /** Unique, file-name safe id. */
  id: string;
  /** Path of the stored body, relative to the snapshot directory. */
  file?: string;
  source: ReceiptSource;
  /** CoinGecko path, Solana RPC method or Jupiter URL (no query). */
  endpoint: string;
  /** Solana RPC only: JSON-RPC method (same as `endpoint`). */
  method?: string;
  /** Query params (CoinGecko, Jupiter) or the JSON-RPC params array (Solana RPC). */
  params: Record<string, unknown> | unknown[];
  fetched_at: string;
  status: number;
  /** Hex sha256 of the uncompressed body. */
  sha256: string;
  /** Size of the uncompressed body. */
  bytes: number;
  encoding?: BodyEncoding;
  /** Size on disk (differs from `bytes` when gzipped). */
  stored_bytes?: number;
  /** Solana RPC only: `result.context.slot` of the response. */
  slot?: number;
  /** Solana RPC only: label of the RPC that answered (never a URL with credentials). */
  via?: string;
  /** Free-form tags written by the snapshot script (ticker, pool, weekend id, page...). */
  meta?: EntryMeta;
}

export interface SnapshotManifest {
  format: typeof SNAPSHOT_FORMAT;
  /** YYYY-MM-DD shown in the UI ("real data recorded on ..."). */
  snapshot_date: string;
  created_at: string;
  updated_at: string;
  generator?: string;
  notes?: string;
  entries: SnapshotEntry[];
}

export interface SnapshotRead<T> {
  data: T;
  receipt: Receipt;
  /** Uncompressed raw body (sha256 already checked). */
  body: string;
  entry: SnapshotEntry;
}

export interface VerifyReport {
  dir: string;
  /** Entries whose body was checked. */
  checked: number;
  failed: { id: string; file: string; reason: string }[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapshotError";
  }
}

export class SnapshotIntegrityError extends SnapshotError {
  constructor(
    readonly entryId: string,
    readonly expected: string,
    readonly actual: string,
  ) {
    super(`Snapshot entry ${entryId}: sha256 mismatch (expected ${expected}, got ${actual})`);
    this.name = "SnapshotIntegrityError";
  }
}

const ID_RE = /^[A-Za-z0-9._-]{1,200}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function entryKey(e: Pick<SnapshotEntry, "source" | "endpoint" | "params">): string {
  return requestKey(e.source, e.endpoint, e.params);
}

/** Resolves `file` inside `dir`, refusing anything that escapes it. */
function insideDir(dir: string, file: string): string {
  const root = resolve(dir);
  const full = resolve(root, file);
  if (full !== root && !full.startsWith(root + sep)) throw new SnapshotError(`Path escapes the snapshot directory: ${file}`);
  return full;
}

function decode(raw: Buffer, encoding: BodyEncoding = "identity"): string {
  return (encoding === "gzip" ? gunzipSync(raw) : raw).toString("utf8");
}

function rpcSlot(body: string): number | undefined {
  try {
    const slot = (JSON.parse(body) as { result?: { context?: { slot?: unknown } } }).result?.context?.slot;
    return typeof slot === "number" ? slot : undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------------------------

export class Snapshot {
  readonly dir: string;
  readonly manifest: SnapshotManifest;
  private readonly byKey = new Map<string, SnapshotEntry>();
  private readonly byId = new Map<string, SnapshotEntry>();
  private readonly bodies = new LRUCache<string, string>({ maxSize: 64 * 1024 * 1024, sizeCalculation: (s) => Math.max(1, s.length) });

  constructor(dir: string, manifest: SnapshotManifest) {
    this.dir = resolve(dir);
    this.manifest = manifest;
    for (const entry of manifest.entries) {
      this.byId.set(entry.id, entry);
      const key = entryKey(entry);
      const prev = this.byKey.get(key);
      // Same request recorded twice: the most recent recording wins.
      if (!prev || prev.fetched_at <= entry.fetched_at) this.byKey.set(key, entry);
    }
  }

  /** Snapshot date (YYYY-MM-DD). */
  get date(): string {
    return this.manifest.snapshot_date;
  }

  get entries(): readonly SnapshotEntry[] {
    return this.manifest.entries;
  }

  get(id: string): SnapshotEntry | undefined {
    return this.byId.get(id);
  }

  /** Entry recorded for exactly this request (param order and `5` vs `"5"` do not matter). */
  find(source: ReceiptSource, endpoint: string, params: Record<string, unknown> | readonly unknown[]): SnapshotEntry | undefined {
    return this.byKey.get(requestKey(source, endpoint, params));
  }

  findCg(req: CgRequest): SnapshotEntry | undefined {
    return this.find("coingecko", req.endpoint, req.params);
  }

  findRpc(method: string, params: readonly unknown[]): SnapshotEntry | undefined {
    return this.find("solana-rpc", method, params);
  }

  filter(predicate: (entry: SnapshotEntry) => boolean): SnapshotEntry[] {
    return this.manifest.entries.filter(predicate);
  }

  /** Body of an entry (uncompressed). Throws `SnapshotIntegrityError` if its sha256 does not match the manifest. */
  readBody(entry: SnapshotEntry): string {
    const cached = this.bodies.get(entry.id);
    if (cached !== undefined) return cached;
    if (!entry.file) throw new SnapshotError(`Snapshot entry ${entry.id}: no file`);
    const path = insideDir(this.dir, entry.file);
    if (!existsSync(path)) throw new SnapshotError(`Snapshot entry ${entry.id}: file missing (${entry.file})`);
    let body: string;
    try {
      body = decode(readFileSync(path), entry.encoding);
    } catch {
      throw new SnapshotError(`Snapshot entry ${entry.id}: cannot read or decompress ${entry.file}`);
    }
    const actual = sha256Hex(body);
    if (actual !== entry.sha256) throw new SnapshotIntegrityError(entry.id, entry.sha256, actual);
    this.bodies.set(entry.id, body);
    return body;
  }

  read<T = unknown>(entry: SnapshotEntry): SnapshotRead<T> {
    const body = this.readBody(entry);
    let data: T;
    try {
      data = JSON.parse(body) as T;
    } catch {
      throw new SnapshotError(`Snapshot entry ${entry.id}: body is not JSON`);
    }
    return { data, body, entry, receipt: this.receipt(entry, body) };
  }

  /** Recorded HTTP-200 response for this request, or null. */
  lookup<T = unknown>(source: ReceiptSource, endpoint: string, params: Record<string, unknown> | readonly unknown[]): SnapshotRead<T> | null {
    const entry = this.find(source, endpoint, params);
    if (!entry || entry.status !== 200) return null;
    return this.read<T>(entry);
  }

  receipt(entry: SnapshotEntry, body?: string): Receipt {
    const isRpc = entry.source === "solana-rpc";
    const slot = entry.slot ?? (isRpc ? rpcSlot(body ?? this.readBody(entry)) : undefined);
    return {
      source: entry.source,
      endpoint: entry.endpoint,
      params: isRpc ? { method: entry.method ?? entry.endpoint, params: entry.params } : { ...(entry.params as Record<string, unknown>) },
      fetched_at: entry.fetched_at,
      sha256: entry.sha256,
      bytes: entry.bytes,
      status: entry.status,
      origin: "snapshot",
      snapshot_date: this.date,
      ...(entry.file ? { file: entry.file } : {}),
      ...(slot !== undefined ? { slot } : {}),
      ...(entry.via ? { via: entry.via } : {}),
    };
  }

  /** Recomputes the sha256 (and size) of every stored body. */
  verify(): VerifyReport {
    const failed: VerifyReport["failed"] = [];
    for (const entry of this.manifest.entries) {
      try {
        if (!entry.file) {
          failed.push({ id: entry.id, file: "", reason: "no file" });
          continue;
        }
        const path = insideDir(this.dir, entry.file);
        if (!existsSync(path)) {
          failed.push({ id: entry.id, file: entry.file, reason: "missing" });
          continue;
        }
        const raw = readFileSync(path);
        const body = decode(raw, entry.encoding);
        const actual = sha256Hex(body);
        if (actual !== entry.sha256) failed.push({ id: entry.id, file: entry.file, reason: `sha256 ${actual} != ${entry.sha256}` });
        else if (byteLength(body) !== entry.bytes) failed.push({ id: entry.id, file: entry.file, reason: `size ${byteLength(body)} != ${entry.bytes}` });
        else if (entry.stored_bytes !== undefined && raw.byteLength !== entry.stored_bytes)
          failed.push({ id: entry.id, file: entry.file, reason: `stored size ${raw.byteLength} != ${entry.stored_bytes}` });
      } catch (err) {
        failed.push({ id: entry.id, file: entry.file ?? "", reason: err instanceof Error ? err.message : "unreadable" });
      }
    }
    return { dir: this.dir, checked: this.manifest.entries.length, failed };
  }
}

/** Loads a snapshot directory (format 1). Throws `SnapshotError` if there is no manifest. */
export function loadSnapshot(dir: string): Snapshot {
  const manifestPath = join(dir, "manifest.json");
  if (!existsSync(manifestPath)) throw new SnapshotError(`No manifest.json in ${dir}`);
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as SnapshotManifest | null;
  if (!manifest || typeof manifest !== "object" || manifest.format !== SNAPSHOT_FORMAT || !Array.isArray(manifest.entries)) {
    throw new SnapshotError(`Unrecognised manifest format in ${manifestPath}`);
  }
  for (const e of manifest.entries) {
    if (!ID_RE.test(e.id)) throw new SnapshotError(`Invalid entry id in ${manifestPath}: ${e.id}`);
    if (e.encoding !== "identity" && e.encoding !== "gzip") throw new SnapshotError(`Invalid encoding for ${e.id}`);
  }
  return new Snapshot(dir, manifest);
}

const DEFAULT_SNAPSHOT_SETTING = join("data", "snapshot", "latest");

/**
 * Directory of the snapshot to serve. `setting` is `SNAPSHOT_DIR` (default `data/snapshot/latest`), relative to `cwd`.
 * Accepts: a directory with a manifest (or a symlink to one); a small text file holding the name of a sibling
 * directory (portable "latest" pointer, no symlink needed); or, if `latest` does not exist, the newest
 * `YYYY-MM-DD` sibling directory that has a manifest. Returns null when nothing is found.
 */
export function resolveSnapshotDir(setting: string | undefined = process.env.SNAPSHOT_DIR, cwd = process.cwd()): string | null {
  const value = setting?.trim() || DEFAULT_SNAPSHOT_SETTING;
  // turbopackIgnore: a runtime path; the snapshot files are added to the server trace by `outputFileTracingIncludes`
  // in next.config.ts (otherwise the whole project would be traced).
  const path = isAbsolute(value) ? value : join(/*turbopackIgnore: true*/ cwd, value);
  if (existsSync(path)) {
    const st = statSync(path);
    if (st.isDirectory()) return existsSync(join(path, "manifest.json")) ? path : null;
    if (st.isFile()) {
      const target = readFileSync(path, "utf8").trim();
      if (!target || !ID_RE.test(target)) return null;
      const dir = join(dirname(path), target);
      return existsSync(join(dir, "manifest.json")) ? dir : null;
    }
    return null;
  }
  if (basename(path) !== "latest") return null;
  const parent = dirname(path);
  if (!existsSync(parent)) return null;
  const dated = readdirSync(parent)
    .filter((name) => DATE_RE.test(name) && existsSync(join(parent, name, "manifest.json")))
    .sort();
  return dated.length > 0 ? join(parent, dated[dated.length - 1]) : null;
}

const opened = new Map<string, Snapshot>();

/** Cached `loadSnapshot` (one parse per directory and process). */
export function openSnapshot(dir: string): Snapshot {
  const key = resolve(dir);
  let snap = opened.get(key);
  if (!snap) {
    snap = loadSnapshot(key);
    opened.set(key, snap);
  }
  return snap;
}

/** Forget cached snapshots (tests; the snapshot script after writing). */
export function clearSnapshotCache(): void {
  opened.clear();
}

/** Verifies every snapshot directory under `data/snapshot`. */
export function verifyAll(cwd = process.cwd()): VerifyReport[] {
  const reports: VerifyReport[] = [];
  const root = join(cwd, "data", "snapshot");
  if (!existsSync(root)) return reports;
  for (const name of readdirSync(root).sort()) {
    const dir = join(root, name);
    if (lstatSync(dir).isDirectory() && existsSync(join(dir, "manifest.json"))) reports.push(loadSnapshot(dir).verify());
  }
  return reports;
}

// ---------------------------------------------------------------------------------------------------------------
// Writing (used by scripts/snapshot.ts, task A3)
// ---------------------------------------------------------------------------------------------------------------

export interface PutRecord {
  source: ReceiptSource;
  /** CoinGecko path, Solana RPC method or Jupiter URL. */
  endpoint: string;
  params: Record<string, unknown> | unknown[];
  /** Raw body exactly as received (uncompressed). */
  body: string;
  fetched_at: string;
  status: number;
  /** Solana RPC: taken from `result.context.slot` when omitted. */
  slot?: number;
  via?: string;
  meta?: EntryMeta;
}

export interface PutOptions {
  /** Entry id (file name). Default: derived from the request, stable across runs. */
  id?: string;
  /** Store the body gzip-compressed (sha256 stays that of the uncompressed body). */
  gzip?: boolean;
}

export interface WriterOptions {
  snapshotDate: string;
  generator?: string;
  notes?: string;
  /** Rewrite manifest.json every N puts (default 10) so an interrupted run can resume. */
  autosaveEvery?: number;
  now?: () => Date;
}

const SUBDIR: Record<ReceiptSource, string> = { coingecko: "cg", "solana-rpc": "rpc", jupiter: "jupiter" };

function defaultId(record: Pick<PutRecord, "source" | "endpoint" | "params">): string {
  const slug = record.endpoint
    .replace(/^https?:\/\//, "")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 120);
  return `${slug || record.source}-${sha256Hex(entryKey(record)).slice(0, 10)}`;
}

function writeAtomic(path: string, data: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

/**
 * Writes a snapshot directory incrementally. Opening an existing directory resumes it: `has()` tells the script
 * which requests are already recorded, so an interrupted run does not repeat calls (idempotent).
 */
export class SnapshotWriter {
  readonly dir: string;
  private readonly manifest: SnapshotManifest;
  private readonly byKey = new Map<string, number>();
  private readonly autosaveEvery: number;
  private readonly now: () => Date;
  private pending = 0;

  constructor(dir: string, options: WriterOptions) {
    if (!DATE_RE.test(options.snapshotDate)) throw new SnapshotError(`snapshotDate must be YYYY-MM-DD: ${options.snapshotDate}`);
    this.dir = resolve(dir);
    this.autosaveEvery = options.autosaveEvery ?? 10;
    this.now = options.now ?? (() => new Date());
    const manifestPath = join(this.dir, "manifest.json");
    if (existsSync(manifestPath)) {
      const loaded = loadSnapshot(this.dir);
      this.manifest = { ...loaded.manifest, entries: [...loaded.manifest.entries] };
    } else {
      const t = this.now().toISOString();
      this.manifest = {
        format: SNAPSHOT_FORMAT,
        snapshot_date: options.snapshotDate,
        created_at: t,
        updated_at: t,
        ...(options.generator ? { generator: options.generator } : {}),
        ...(options.notes ? { notes: options.notes } : {}),
        entries: [],
      };
    }
    this.manifest.entries.forEach((e, i) => this.byKey.set(entryKey(e), i));
  }

  has(source: ReceiptSource, endpoint: string, params: Record<string, unknown> | unknown[]): boolean {
    const i = this.byKey.get(requestKey(source, endpoint, params));
    return i !== undefined && existsSync(insideDir(this.dir, this.manifest.entries[i].file ?? ""));
  }

  get(source: ReceiptSource, endpoint: string, params: Record<string, unknown> | unknown[]): SnapshotEntry | undefined {
    const i = this.byKey.get(requestKey(source, endpoint, params));
    return i === undefined ? undefined : this.manifest.entries[i];
  }

  get entries(): readonly SnapshotEntry[] {
    return this.manifest.entries;
  }

  /** Stores one response (replacing an earlier recording of the same request) and returns its manifest entry. */
  put(record: PutRecord, options: PutOptions = {}): StoredEntry {
    const key = entryKey(record);
    const existing = this.byKey.get(key);
    const id = options.id ?? (existing !== undefined ? this.manifest.entries[existing].id : defaultId(record));
    if (!ID_RE.test(id)) throw new SnapshotError(`Invalid entry id: ${id}`);
    const clash = this.manifest.entries.findIndex((e) => e.id === id);
    if (clash !== -1 && clash !== existing) throw new SnapshotError(`Entry id ${id} already used by another request`);

    const gzip = options.gzip ?? false;
    const file = `${SUBDIR[record.source]}/${id}.json${gzip ? ".gz" : ""}`;
    const stored = gzip ? gzipSync(Buffer.from(record.body, "utf8"), { level: 9 }) : Buffer.from(record.body, "utf8");
    writeAtomic(insideDir(this.dir, file), stored);

    const isRpc = record.source === "solana-rpc";
    const slot = record.slot ?? (isRpc ? rpcSlot(record.body) : undefined);
    const entry: StoredEntry = {
      id,
      file,
      source: record.source,
      endpoint: record.endpoint,
      ...(isRpc ? { method: record.endpoint } : {}),
      params: record.params,
      fetched_at: record.fetched_at,
      status: record.status,
      sha256: sha256Hex(record.body),
      bytes: byteLength(record.body),
      encoding: gzip ? "gzip" : "identity",
      stored_bytes: stored.byteLength,
      ...(slot !== undefined ? { slot } : {}),
      ...(record.via ? { via: record.via } : {}),
      ...(record.meta ? { meta: record.meta } : {}),
    };
    if (existing !== undefined) this.manifest.entries[existing] = entry;
    else {
      this.manifest.entries.push(entry);
      this.byKey.set(key, this.manifest.entries.length - 1);
    }
    if (++this.pending >= this.autosaveEvery) this.save();
    return entry;
  }

  /** Writes manifest.json (entries sorted by id for stable diffs). */
  save(): void {
    this.manifest.updated_at = this.now().toISOString();
    const sorted = [...this.manifest.entries].sort((a, b) => a.id.localeCompare(b.id));
    writeAtomic(join(this.dir, "manifest.json"), JSON.stringify({ ...this.manifest, entries: sorted }, null, 2) + "\n");
    this.pending = 0;
  }
}
