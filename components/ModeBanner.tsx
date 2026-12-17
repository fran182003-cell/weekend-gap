// Data mode banner shown at the top of every data view.
// Replay: "Replay · weekend of … · Sun 19:00 ET · real GeckoTerminal data recorded on …"
// Live:   "LIVE · …" (only while the US market is closed).

import { formatUtcDate, formatUtcDateTime } from "@/lib/ui/format";

export type DataMode = "live" | "snapshot";

type Props = {
  mode: DataMode;
  /** ISO timestamp of the snapshot recording (required to label Replay honestly). */
  snapshotDate?: string;
  /** Human label of the weekend being replayed, e.g. "Nov 28–30, 2026". */
  weekendLabel?: string;
  /** Observation time label, e.g. "Sun 19:00 ET". */
  observationLabel?: string;
  /** Why the app fell back to recorded data (e.g. "no API key configured"). */
  fallbackReason?: string;
  /** ISO timestamp of recorded Solana RPC data, when the RPC was not used live. */
  solanaSnapshotDate?: string;
  className?: string;
};

export function ModeBanner({
  mode,
  snapshotDate,
  weekendLabel,
  observationLabel,
  fallbackReason,
  solanaSnapshotDate,
  className = "",
}: Props) {
  const isLive = mode === "live";
  const parts: string[] = [];
  if (weekendLabel) parts.push(`weekend of ${weekendLabel}`);
  if (observationLabel) parts.push(observationLabel);
  if (isLive) {
    parts.push("live GeckoTerminal data via CoinGecko API");
  } else {
    parts.push(
      snapshotDate
        ? `real GeckoTerminal data recorded on ${formatUtcDate(snapshotDate)}`
        : "real GeckoTerminal data, recorded snapshot",
    );
  }

  return (
    <div
      data-testid="mode-banner"
      data-mode={mode}
      role="status"
      className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-sm ${
        isLive ? "border-live/40 bg-live/10" : "border-border bg-surface"
      } ${className}`}
    >
      <span
        className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 font-mono text-xs font-semibold uppercase tracking-wider ${
          isLive ? "bg-live text-background" : "bg-foreground/10 text-foreground"
        }`}
      >
        {isLive ? (
          <span aria-hidden className="h-1.5 w-1.5 animate-pulse rounded-full bg-background" />
        ) : null}
        {isLive ? "Live" : "Replay"}
      </span>
      <span className="text-foreground/90">{parts.join(" · ")}</span>
      {!isLive && snapshotDate ? (
        <span className="font-mono text-xs text-muted" title="Snapshot recording time">
          {formatUtcDateTime(snapshotDate)}
        </span>
      ) : null}
      {fallbackReason ? (
        <span className="w-full text-xs text-warn">Showing recorded data: {fallbackReason}.</span>
      ) : null}
      {solanaSnapshotDate ? (
        <span className="w-full text-xs text-muted">
          Solana data recorded on {formatUtcDateTime(solanaSnapshotDate)} (RPC unavailable or not
          configured).
        </span>
      ) : null}
    </div>
  );
}
