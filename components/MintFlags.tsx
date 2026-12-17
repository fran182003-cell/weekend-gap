// Token-2022 mint flags of a position (A11): what the issuer can do to a holder, read from the mint account by
// Solana RPC. Red: paused now or permanent delegate; amber: pausable, freeze authority, multiplier.

import { Attribution } from "@/components/Attribution";
import { ReceiptPopover } from "@/components/ReceiptPopover";
import type { Receipt } from "@/lib/cg/receipt";
import { formatUtcDateTime } from "@/lib/ui/format";
import type { MintFlags as MintFlagsData } from "@/lib/solana/mint";
import { mintFlagChips, type FlagTone } from "@/lib/wallet/exposure";

const TONE: Record<FlagTone, string> = {
  danger: "border-danger/50 bg-danger/10 text-danger",
  warn: "border-warn/50 bg-warn/10 text-warn",
  muted: "border-border bg-foreground/5 text-muted",
};

type Props = {
  ticker: string;
  flags: MintFlagsData | null;
  receipts: readonly Receipt[];
  /** "recorded Dec 3, 2026" when the RPC answer comes from the snapshot. */
  recordedAt?: string | null;
};

export function MintFlags({ ticker, flags, receipts, recordedAt }: Props) {
  if (!flags) {
    return (
      <div className="flex flex-col gap-1.5">
        <p className="text-xs text-warn">Mint flags could not be read for this token.</p>
        <Attribution kind="solana-rpc" />
      </div>
    );
  }
  const chips = mintFlagChips(flags);
  return (
    <div className="flex flex-col gap-2" data-testid="mint-flags">
      <div className="flex items-center gap-2">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-muted">What the issuer can do</h4>
        <ReceiptPopover receipts={receipts} label={`Receipts for the ${ticker} mint flags`} />
      </div>
      {chips.length === 0 ? (
        <p className="text-xs text-muted">No issuer controls found on this mint.</p>
      ) : (
        <ul className="flex flex-wrap gap-1.5">
          {chips.map((c) => (
            <li
              key={c.id}
              data-flag={c.id}
              data-tone={c.tone}
              title={c.detail}
              className={`rounded border px-2 py-0.5 text-[11px] font-medium ${TONE[c.tone]}`}
            >
              {c.label}
            </li>
          ))}
        </ul>
      )}
      <details className="text-[11px] text-muted">
        <summary className="cursor-pointer select-none hover:text-foreground">What these mean</summary>
        <ul className="mt-1 list-disc space-y-0.5 pl-4">
          {chips.map((c) => (
            <li key={c.id}>
              <span className="text-foreground/80">{c.label}:</span> {c.detail}
            </li>
          ))}
          <li>Token program: {flags.isToken2022 ? "Token-2022" : "SPL Token"}</li>
        </ul>
      </details>
      <Attribution kind="solana-rpc" note={recordedAt ? `recorded ${formatUtcDateTime(recordedAt)}` : "getAccountInfo (jsonParsed)"} />
    </div>
  );
}
