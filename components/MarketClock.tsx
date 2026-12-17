"use client";

// NYSE status and countdown (A8), from lib/gap/calendar.ts `marketStatus`. Rendered after mount only, so server and
// client HTML match (the clock depends on the visitor's "now").
import { useEffect, useState } from "react";

import { marketStatus, type MarketStatus } from "@/lib/gap/calendar";
import { etClock } from "@/lib/ui/desk";

function countdown(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const hh = String(h).padStart(2, "0");
  const mm = String(m).padStart(2, "0");
  const ss = String(sec).padStart(2, "0");
  return d > 0 ? `${d}d ${hh}h ${mm}m` : `${hh}:${mm}:${ss}`;
}

function describe(st: MarketStatus, now: number): { tone: "live" | "open" | "idle"; title: string; detail: string } {
  if (st.phase === "weekend" && st.nextOpen) {
    return {
      tone: "live",
      title: "NYSE closed: the weekend gap is open now",
      detail: `Tokenized stocks are trading on Solana. NYSE opens ${etClock(st.nextOpen.getTime())} in ${countdown(st.nextOpen.getTime() - now)}.`,
    };
  }
  const nextWindow = st.nextWeekend.tClose.getTime();
  const windowText = `Next weekend window: ${etClock(nextWindow)} (in ${countdown(nextWindow - now)}).`;
  if (st.phase === "open" && st.sessionClose) {
    return { tone: "open", title: "NYSE open: no gap right now", detail: `Closes ${etClock(st.sessionClose.getTime())}. ${windowText}` };
  }
  if (st.phase === "holiday") {
    return { tone: "idle", title: `NYSE closed (${st.holiday ?? "holiday"})`, detail: windowText };
  }
  return { tone: "idle", title: "NYSE closed overnight", detail: windowText };
}

export function MarketClock() {
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  if (now === null) {
    return (
      <div data-testid="market-clock" className="h-[3.25rem] rounded-md border border-border bg-surface px-3 py-2 text-sm text-muted">
        Checking the NYSE calendar…
      </div>
    );
  }

  let info: ReturnType<typeof describe>;
  try {
    info = describe(marketStatus(new Date(now)), now);
  } catch {
    // Outside the hard-coded NYSE calendar coverage: say so rather than guess.
    return (
      <div data-testid="market-clock" className="rounded-md border border-border bg-surface px-3 py-2 text-sm text-muted">
        Market status unavailable for this date (outside the NYSE calendar coverage).
      </div>
    );
  }

  const dot = info.tone === "live" ? "bg-live animate-pulse" : info.tone === "open" ? "bg-warn" : "bg-muted";
  return (
    <div
      data-testid="market-clock"
      data-phase={info.tone}
      role="status"
      aria-live="off"
      className={`rounded-md border px-3 py-2 text-sm ${info.tone === "live" ? "border-live/40 bg-live/10" : "border-border bg-surface"}`}
    >
      <p className="flex items-center gap-2 font-medium">
        <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${dot}`} />
        {info.title}
      </p>
      <p className="tabular mt-0.5 font-mono text-xs text-muted">{info.detail}</p>
    </div>
  );
}
