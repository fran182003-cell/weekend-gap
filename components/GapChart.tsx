"use client";

// Price charts of the ticker page (A9), all in New York time:
// - WeekendPathChart: 5-minute closes of one weekend, the closed market shaded (Friday close → Monday open), the
//   Friday close (onchain) as a horizontal line, C_fri / P_obs / O_mon marked, plus timestamped event marks.
// - MondayZoomChart: the Monday morning before the open, candle by candle (range bars + close line), with the
//   highlighted candle (e.g. the one that contains an SEC filing) and the open.
// - HistoryChart: hourly closes of the largest pool (~100 days) with every weekend shaded, the selected weekend
//   stronger, and the aggregated tokenized price (`/rwas/{id}/market_chart`) when recorded.
// Data arrives already trimmed by the server page (lib/ui/ticker.ts).

import { useMemo } from "react";
import {
  Bar,
  CartesianGrid,
  Cell,
  ComposedChart,
  Line,
  LineChart,
  ReferenceArea,
  ReferenceDot,
  ReferenceLine,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import type { BarPoint, LinePoint } from "@/lib/ui/ticker";
import { formatEtDateTime, formatEtDay, formatEtTime, formatPct, formatUsd, formatUsdCompact } from "@/lib/ui/format";

// Theme colors (app/globals.css). SVG presentation attributes do not resolve CSS variables reliably.
const C = {
  accent: "#8dc63f",
  muted: "#8b93a7",
  border: "#232a38",
  fg: "#e6e8ee",
  warn: "#f5b84b",
  up: "#3fbf8f",
  down: "#f2626b",
  closed: "#5b6b8c",
  rwa: "#7aa2f7",
};

const AXIS = { stroke: C.border, tick: { fill: C.muted, fontSize: 11 }, tickLine: false } as const;

/** Ticks at New York wall-clock hours that are multiples of `stepHours` within [from, to] (unix s). */
function etTicks(from: number, to: number, stepHours: number): number[] {
  const out: number[] = [];
  for (let t = Math.ceil(from / 3600) * 3600; t <= to; t += 3600) {
    const hh = Number(formatEtTime(t * 1000).slice(0, 2));
    if (hh % stepHours === 0) out.push(t);
  }
  return out;
}

/** Ticks at New York midnights every `everyDays` days within [from, to] (unix s). */
function dayTicks(from: number, to: number, everyDays: number): number[] {
  const out: number[] = [];
  let day = 0;
  for (let t = Math.ceil(from / 3600) * 3600; t <= to; t += 3600) {
    if (formatEtTime(t * 1000) === "00:00") {
      if (day % everyDays === 0) out.push(t);
      day++;
    }
  }
  return out;
}

function etTickLabel(t: number): string {
  const time = formatEtTime(t * 1000);
  return time === "00:00" ? formatEtDay(t * 1000).split(",")[0] : time;
}

type TooltipProps = { active?: boolean; payload?: readonly { payload?: unknown }[] };

function PriceTooltip({ active, payload, cFri }: TooltipProps & { cFri?: number }) {
  if (!active || !payload?.length) return null;
  const p = payload[0]?.payload as (LinePoint & { rwa?: number }) | BarPoint | undefined;
  if (!p) return null;
  const bar = "hl" in p ? p : null;
  return (
    <div className="rounded border border-border bg-background/95 px-2 py-1.5 font-mono text-[11px] leading-relaxed text-foreground shadow-lg">
      <div className="text-muted">{formatEtDateTime(p.t * 1000)}</div>
      {bar ? (
        <>
          <div>
            O {formatUsd(bar.o)} · C {formatUsd(bar.c)}
          </div>
          <div className="text-muted">
            L {formatUsd(bar.hl[0])} · H {formatUsd(bar.hl[1])} · vol {formatUsdCompact(bar.v)}
          </div>
        </>
      ) : (
        <div>close {formatUsd(p.c)}</div>
      )}
      {"rwa" in p && typeof p.rwa === "number" ? <div className="text-[#7aa2f7]">tokenized (CoinGecko) {formatUsd(p.rwa)}</div> : null}
      {cFri ? <div className="text-muted">vs Friday close {formatPct(p.c / cFri - 1, { digits: 2, signed: true })}</div> : null}
    </div>
  );
}

export type ChartPoint = { key: string; label: string; t: number; price: number };
export type ChartMark = { t: number; label: string };

type PathProps = {
  line: LinePoint[];
  /** Closed market: t_close → t_open (unix s). */
  closed: { from: number; to: number };
  cFri: number | null;
  points: ChartPoint[];
  marks?: ChartMark[];
  /** A candle to highlight (unix s range). */
  highlight?: { from: number; to: number } | null;
  ariaLabel: string;
};

export function WeekendPathChart({ line, closed, cFri, points, marks = [], highlight, ariaLabel }: PathProps) {
  const from = line[0]?.t ?? closed.from;
  const to = line.at(-1)?.t ?? closed.to;
  const ticks = useMemo(() => etTicks(from, to, 12), [from, to]);
  if (line.length === 0) return <p className="text-sm text-muted">No 5-minute candles recorded for this weekend.</p>;
  return (
    <figure role="img" aria-label={ariaLabel} data-testid="weekend-path-chart" className="w-full">
      <LineChart responsive data={line} margin={{ top: 16, right: 12, bottom: 0, left: 0 }} style={{ width: "100%", height: 280 }}>
        <CartesianGrid stroke={C.border} strokeDasharray="2 4" vertical={false} />
        <ReferenceArea x1={closed.from} x2={closed.to} fill={C.closed} fillOpacity={0.16} ifOverflow="hidden" label={{ value: "US market closed", position: "insideTop", fill: C.muted, fontSize: 11 }} />
        {highlight ? <ReferenceArea x1={highlight.from} x2={highlight.to} fill={C.warn} fillOpacity={0.5} ifOverflow="hidden" /> : null}
        <XAxis dataKey="t" type="number" domain={[from, to]} ticks={ticks} tickFormatter={etTickLabel} {...AXIS} />
        <YAxis domain={["auto", "auto"]} width={56} tickFormatter={(v: number) => `$${v.toFixed(v >= 100 ? 0 : 2)}`} {...AXIS} />
        <Tooltip content={<PriceTooltip cFri={cFri ?? undefined} />} />
        {cFri ? (
          <ReferenceLine y={cFri} stroke={C.fg} strokeDasharray="5 4" strokeOpacity={0.7} label={{ value: `Friday close (onchain) ${formatUsd(cFri)}`, position: "insideBottomRight", fill: C.fg, fontSize: 11 }} />
        ) : null}
        {marks.map((m) => (
          <ReferenceLine key={m.t} x={m.t} stroke={C.warn} strokeDasharray="3 3" />
        ))}
        <Line type="linear" dataKey="c" stroke={C.accent} strokeWidth={1.5} dot={false} isAnimationActive={false} />
        {points.map((p) => (
          <ReferenceDot key={p.key} x={p.t} y={p.price} r={4} fill={p.key === "o_mon" ? C.warn : C.fg} stroke={C.border} label={{ value: p.label, position: "top", fill: C.fg, fontSize: 11 }} />
        ))}
      </LineChart>
    </figure>
  );
}

type ZoomProps = {
  bars: BarPoint[];
  cFri: number | null;
  /** t_open (unix s). */
  open: number;
  marks?: ChartMark[];
  /** Start of the highlighted candle (unix s). */
  highlight?: number | null;
  ariaLabel: string;
};

export function MondayZoomChart({ bars, cFri, open, marks = [], highlight, ariaLabel }: ZoomProps) {
  const from = bars[0]?.t ?? open;
  const to = bars.at(-1)?.t ?? open;
  const ticks = useMemo(() => {
    const out: number[] = [];
    for (let t = Math.ceil(from / 1800) * 1800; t <= to; t += 1800) out.push(t);
    return out;
  }, [from, to]);
  if (bars.length === 0) return null;
  return (
    <figure role="img" aria-label={ariaLabel} data-testid="monday-zoom-chart" className="w-full">
      <ComposedChart responsive data={bars} margin={{ top: 16, right: 12, bottom: 0, left: 0 }} barCategoryGap={1} style={{ width: "100%", height: 240 }}>
        <CartesianGrid stroke={C.border} strokeDasharray="2 4" vertical={false} />
        <ReferenceArea x1={from - 150} x2={open} fill={C.closed} fillOpacity={0.16} ifOverflow="hidden" label={{ value: "before the open", position: "insideTopLeft", fill: C.muted, fontSize: 11 }} />
        <XAxis dataKey="t" type="number" domain={[from - 150, to + 150]} ticks={ticks} tickFormatter={(t: number) => formatEtTime(t * 1000)} {...AXIS} />
        <YAxis domain={["auto", "auto"]} width={56} tickFormatter={(v: number) => `$${v.toFixed(v >= 100 ? 0 : 2)}`} {...AXIS} />
        <Tooltip content={<PriceTooltip cFri={cFri ?? undefined} />} />
        {cFri ? <ReferenceLine y={cFri} stroke={C.fg} strokeDasharray="5 4" strokeOpacity={0.5} /> : null}
        <ReferenceLine x={open} stroke={C.fg} strokeOpacity={0.6} label={{ value: "09:30 open", position: "insideTopRight", fill: C.fg, fontSize: 11 }} />
        {marks.map((m) => (
          <ReferenceLine key={m.t} x={m.t} stroke={C.warn} strokeDasharray="3 3" label={{ value: m.label, position: "insideBottomRight", fill: C.warn, fontSize: 11 }} />
        ))}
        <Bar dataKey="hl" isAnimationActive={false} barSize={6}>
          {bars.map((b) => (
            <Cell key={b.t} fill={b.t === highlight ? C.warn : b.c >= b.o ? C.up : C.down} fillOpacity={b.t === highlight ? 1 : 0.6} />
          ))}
        </Bar>
        <Line type="stepAfter" dataKey="c" stroke={C.accent} strokeWidth={1.2} dot={false} isAnimationActive={false} />
      </ComposedChart>
    </figure>
  );
}

type HistoryProps = {
  line: (LinePoint & { rwa?: number })[];
  closed: { id: string; from: number; to: number }[];
  selected: string | null;
  hasRwa: boolean;
  ariaLabel: string;
};

export function HistoryChart({ line, closed, selected, hasRwa, ariaLabel }: HistoryProps) {
  const from = line[0]?.t ?? 0;
  const to = line.at(-1)?.t ?? 0;
  const ticks = useMemo(() => dayTicks(from, to, 14), [from, to]);
  if (line.length === 0) return <p className="text-sm text-muted">No hourly candles recorded.</p>;
  return (
    <figure role="img" aria-label={ariaLabel} data-testid="history-chart" className="w-full">
      <LineChart responsive data={line} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} style={{ width: "100%", height: 220 }}>
        <CartesianGrid stroke={C.border} strokeDasharray="2 4" vertical={false} />
        {closed.map((w) => (
          <ReferenceArea key={w.id} x1={w.from} x2={w.to} fill={w.id === selected ? C.warn : C.closed} fillOpacity={w.id === selected ? 0.35 : 0.14} ifOverflow="hidden" />
        ))}
        <XAxis dataKey="t" type="number" domain={[from, to]} ticks={ticks} tickFormatter={(t: number) => formatEtDay(t * 1000).split(", ")[1] ?? ""} {...AXIS} />
        <YAxis domain={["auto", "auto"]} width={56} tickFormatter={(v: number) => `$${v.toFixed(v >= 100 ? 0 : 2)}`} {...AXIS} />
        <Tooltip content={<PriceTooltip />} />
        <Line type="linear" dataKey="c" stroke={C.accent} strokeWidth={1.2} dot={false} isAnimationActive={false} />
        {hasRwa ? <Line type="linear" dataKey="rwa" stroke={C.rwa} strokeWidth={1} strokeOpacity={0.8} dot={false} connectNulls isAnimationActive={false} /> : null}
      </LineChart>
    </figure>
  );
}
