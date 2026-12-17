"use client";

// Histogram of the Monday gap g of one ticker (A9): usable weekends only, fixed-width bins (lib/ui/ticker.ts).
// Bins holding a flagged extreme event are drawn in the warning color so the outlier is visible, not hidden.

import { Bar, BarChart, CartesianGrid, Cell, Tooltip, XAxis, YAxis } from "recharts";

import type { HistogramBin } from "@/lib/ui/ticker";
import { formatPct } from "@/lib/ui/format";

const C = { accent: "#8dc63f", warn: "#f5b84b", muted: "#8b93a7", border: "#232a38" };

type Props = {
  bins: HistogramBin[];
  /** Bin width (fraction). */
  width: number;
  ariaLabel: string;
};

function binLabel(b: HistogramBin): string {
  return formatPct(b.from, { digits: Math.abs(b.from * 100) % 1 === 0 ? 0 : 1, signed: true });
}

function BinTooltip({ active, payload }: { active?: boolean; payload?: readonly { payload?: unknown }[] }) {
  const b = active ? (payload?.[0]?.payload as HistogramBin | undefined) : undefined;
  if (!b) return null;
  return (
    <div className="rounded border border-border bg-background/95 px-2 py-1.5 font-mono text-[11px] text-foreground shadow-lg">
      <div>
        g in [{formatPct(b.from, { digits: 1, signed: true })}, {formatPct(b.to, { digits: 1, signed: true })})
      </div>
      <div className="text-muted">
        {b.count} weekend{b.count === 1 ? "" : "s"}
        {b.extreme > 0 ? ` (${b.extreme} extreme event)` : ""}
      </div>
    </div>
  );
}

export function Distribution({ bins, width, ariaLabel }: Props) {
  if (bins.length === 0) return <p className="text-sm text-muted">No usable weekend yet.</p>;
  const data = bins.map((b) => ({ ...b, label: binLabel(b) }));
  return (
    <figure role="img" aria-label={ariaLabel} data-testid="g-histogram" className="w-full">
      <BarChart responsive data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap={1} style={{ width: "100%", height: 200 }}>
        <CartesianGrid stroke={C.border} strokeDasharray="2 4" vertical={false} />
        <XAxis dataKey="label" stroke={C.border} tick={{ fill: C.muted, fontSize: 10 }} tickLine={false} interval="preserveStartEnd" minTickGap={12} />
        <YAxis allowDecimals={false} width={28} stroke={C.border} tick={{ fill: C.muted, fontSize: 11 }} tickLine={false} />
        <Tooltip content={<BinTooltip />} cursor={{ fill: "rgba(255,255,255,0.04)" }} />
        <Bar dataKey="count" isAnimationActive={false}>
          {data.map((b) => (
            <Cell key={b.from} fill={b.extreme > 0 ? C.warn : C.accent} fillOpacity={b.extreme > 0 ? 1 : 0.75} />
          ))}
        </Bar>
      </BarChart>
      <figcaption className="mt-1 text-[11px] text-muted">
        Bins of {formatPct(width, { digits: width * 100 < 1 ? 1 : 0 })}; each bar starts at the label.
      </figcaption>
    </figure>
  );
}
