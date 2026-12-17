// Sample-size badge shown next to every statistic (C3: "n = 41 · 95% CI [..]").
// Adds a "small sample" flag when n < 20 and the excluded count when given.

import { formatCi, isSmallSample, SMALL_SAMPLE_N } from "@/lib/ui/format";

type Props = {
  /** Weekends (or observations) used in the statistic. */
  n: number;
  /** 95% confidence interval as fractions, e.g. Wilson [0.31, 0.58]. */
  ci?: readonly [number, number];
  /** Weekends excluded (staleness, missing trades…). */
  excluded?: number;
  /** Short reason shown in the tooltip of the excluded count. */
  excludedReason?: string;
  className?: string;
};

export function StatBadge({ n, ci, excluded, excludedReason, className = "" }: Props) {
  const small = isSmallSample(n);
  return (
    <span
      data-testid="stat-badge"
      data-n={n}
      data-small-sample={small ? "true" : "false"}
      className={`inline-flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted ${className}`}
    >
      <span className="rounded border border-border px-1.5 py-0.5">
        n = {n}
        {ci ? <> · 95% CI {formatCi(ci)}</> : null}
      </span>
      {excluded !== undefined && excluded > 0 ? (
        <span
          className="rounded border border-border px-1.5 py-0.5"
          title={excludedReason ? `Excluded: ${excludedReason}` : undefined}
        >
          excluded: {excluded}
          {excludedReason ? ` (${excludedReason})` : ""}
        </span>
      ) : null}
      {small ? (
        <span
          className="rounded border border-warn/40 bg-warn/10 px-1.5 py-0.5 text-warn"
          title={`Fewer than ${SMALL_SAMPLE_N} observations: read with caution.`}
        >
          small sample
        </span>
      ) : null}
    </span>
  );
}
