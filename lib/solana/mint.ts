// Token-2022 mint flags (A10): what the issuer can do to a holder, read from the mint account by RPC.
//
// Every xStocks mint has: permanentDelegate, pausableConfig,
// scaledUiAmountConfig, defaultAccountState, transferHook, confidentialTransferMint, metadataPointer, tokenMetadata,
// plus a freeze authority. This module turns the parsed account into plain, JSON-safe flags for the UI (A11).
//
// Scaled UI Amount (risk 12): the multiplier in force is `newMultiplier` once `newMultiplierEffectiveTimestamp` has
// passed (the `multiplier` field then holds the *previous* value), as Token-2022 computes it
// (`unix_timestamp >= new_multiplier_effective_timestamp`). The multiplier only changes what wallets *display*
// (`uiAmount`); positions are valued with the raw amount (see holdings.ts).

import type { Receipt } from "../cg/receipt";
import type { CallOptions, FallbackReason, Origin } from "../data/source";
import { TOKEN_2022_PROGRAM_ID } from "./address";
import { readMintAccount, type MintExtension, type ParsedMintAccount, type RpcReader } from "./rpc";

export interface ScaledUiAmount {
  authority: string | null;
  /** Raw decimal strings as stored in the mint. */
  multiplierRaw: string;
  newMultiplierRaw: string;
  /** `multiplier` field: the value in force *before* `newMultiplierEffectiveTimestamp`. */
  multiplier: number;
  newMultiplier: number;
  /** Unix seconds. */
  newMultiplierEffectiveTimestamp: number;
  newMultiplierEffectiveAt: string;
  /** Multiplier in force at `asOf`. */
  effectiveMultiplier: number;
  effectiveField: "multiplier" | "newMultiplier";
  /** A different multiplier is scheduled after `asOf` (dividend / corporate action): displayed amounts will change. */
  pendingChange: boolean;
}

export interface MintFlags {
  mint: string;
  /** Token program that owns the mint. */
  tokenProgram: string;
  isToken2022: boolean;
  decimals: number;
  supplyRaw: string;
  mintAuthority: string | null;
  /** Can freeze any token account of this mint. */
  freezeAuthority: string | null;
  /** Can transfer or burn tokens from any account of this mint, without the holder's signature. */
  permanentDelegate: string | null;
  /** Can pause every transfer of this mint; `paused` is the state when read. */
  pausable: { authority: string | null; paused: boolean } | null;
  scaledUiAmount: ScaledUiAmount | null;
  /** `frozen` means new accounts start frozen until the issuer thaws them. */
  defaultAccountState: string | null;
  transferHook: { authority: string | null; programId: string | null } | null;
  metadata: { name: string | null; symbol: string | null; uri: string | null } | null;
  /** Names of all extensions, as listed by the RPC. */
  extensions: string[];
  /** Summary for badges (red / amber in the UI). */
  risk: {
    paused: boolean;
    canPause: boolean;
    canFreeze: boolean;
    canSeize: boolean;
    newAccountsFrozen: boolean;
    hasTransferHook: boolean;
    multiplierChangePending: boolean;
  };
  /** Time used to pick the effective multiplier. */
  asOf: string;
}

export class MintFlagsError extends Error {
  constructor(what: string) {
    super(`Invalid mint flags: ${what}`);
    this.name = "MintFlagsError";
  }
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function multiplierNumber(value: unknown, field: string): { raw: string; value: number } {
  const raw = typeof value === "number" ? String(value) : typeof value === "string" ? value : "";
  const n = Number(raw);
  if (raw === "" || !Number.isFinite(n) || n <= 0) throw new MintFlagsError(`scaledUiAmountConfig.${field}`);
  return { raw, value: n };
}

/** Multiplier in force at `nowSec` (unix seconds). */
export function effectiveMultiplier(
  config: { multiplier: number; newMultiplier: number; newMultiplierEffectiveTimestamp: number },
  nowSec: number,
): { value: number; field: "multiplier" | "newMultiplier" } {
  return nowSec >= config.newMultiplierEffectiveTimestamp
    ? { value: config.newMultiplier, field: "newMultiplier" }
    : { value: config.multiplier, field: "multiplier" };
}

export function parseScaledUiAmount(state: Record<string, unknown>, nowSec: number): ScaledUiAmount {
  const m = multiplierNumber(state.multiplier, "multiplier");
  const nm = multiplierNumber(state.newMultiplier, "newMultiplier");
  const ts = state.newMultiplierEffectiveTimestamp;
  if (typeof ts !== "number" || !Number.isSafeInteger(ts) || ts < 0) throw new MintFlagsError("scaledUiAmountConfig.newMultiplierEffectiveTimestamp");
  const eff = effectiveMultiplier({ multiplier: m.value, newMultiplier: nm.value, newMultiplierEffectiveTimestamp: ts }, nowSec);
  return {
    authority: str(state.authority),
    multiplierRaw: m.raw,
    newMultiplierRaw: nm.raw,
    multiplier: m.value,
    newMultiplier: nm.value,
    newMultiplierEffectiveTimestamp: ts,
    newMultiplierEffectiveAt: new Date(ts * 1000).toISOString(),
    effectiveMultiplier: eff.value,
    effectiveField: eff.field,
    pendingChange: nowSec < ts && nm.value !== m.value,
  };
}

/** Flags of a parsed mint account (see `parseMintAccountValue` in rpc.ts). `nowSec` picks the multiplier in force. */
export function mintFlagsFromAccount(mint: string, account: ParsedMintAccount, nowSec: number): MintFlags {
  const info = account.data.parsed.info;
  const extensions: MintExtension[] = info.extensions ?? [];
  const ext = (name: string): Record<string, unknown> | null => {
    const found = extensions.find((e) => e.extension === name);
    return found ? (found.state ?? {}) : null;
  };

  const delegate = ext("permanentDelegate");
  const pausableState = ext("pausableConfig");
  const scaled = ext("scaledUiAmountConfig");
  const defaultState = ext("defaultAccountState");
  const hook = ext("transferHook");
  const meta = ext("tokenMetadata");

  if (pausableState && typeof pausableState.paused !== "boolean") throw new MintFlagsError("pausableConfig.paused");

  const pausable = pausableState ? { authority: str(pausableState.authority), paused: pausableState.paused === true } : null;
  const scaledUiAmount = scaled ? parseScaledUiAmount(scaled, nowSec) : null;
  const permanentDelegate = delegate ? str(delegate.delegate) : null;
  const freezeAuthority = info.freezeAuthority ?? null;
  const defaultAccountState = defaultState ? str(defaultState.accountState) : null;
  const transferHook = hook ? { authority: str(hook.authority), programId: str(hook.programId) } : null;

  return {
    mint,
    tokenProgram: account.owner,
    isToken2022: account.owner === TOKEN_2022_PROGRAM_ID,
    decimals: info.decimals,
    supplyRaw: info.supply,
    mintAuthority: info.mintAuthority ?? null,
    freezeAuthority,
    permanentDelegate,
    pausable,
    scaledUiAmount,
    defaultAccountState,
    transferHook,
    metadata: meta ? { name: str(meta.name), symbol: str(meta.symbol), uri: str(meta.uri) } : null,
    extensions: extensions.map((e) => e.extension),
    risk: {
      paused: pausable?.paused ?? false,
      // A pausable config with no authority can never be paused again.
      canPause: pausable !== null && (pausable.paused || pausable.authority !== null),
      canFreeze: freezeAuthority !== null,
      canSeize: permanentDelegate !== null,
      newAccountsFrozen: defaultAccountState === "frozen",
      hasTransferHook: transferHook?.programId != null,
      multiplierChangePending: scaledUiAmount?.pendingChange ?? false,
    },
    asOf: new Date(nowSec * 1000).toISOString(),
  };
}

export interface MintFlagsRead {
  flags: MintFlags;
  receipt: Receipt;
  origin: Origin;
  fallback: FallbackReason | null;
  slot: number | null;
}

/** Reads and interprets one mint (RPC `getAccountInfo`, cached 10 min by the data source). */
export async function readMintFlags(reader: RpcReader, mint: string, options: CallOptions & { now?: number } = {}): Promise<MintFlagsRead> {
  const read = await readMintAccount(reader, mint, options);
  const nowSec = Math.floor((options.now ?? Date.now()) / 1000);
  return { flags: mintFlagsFromAccount(mint, read.value, nowSec), receipt: read.receipt, origin: read.origin, fallback: read.fallback, slot: read.slot };
}
