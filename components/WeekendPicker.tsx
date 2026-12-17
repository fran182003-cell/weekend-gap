"use client";

// Weekend and observation-time selectors of the Desk (A8). Navigates to /?weekend=…&obs=… so the server renders the
// board for that choice (cached 60 s); shows a pending state while the new board loads.
import { usePathname, useRouter } from "next/navigation";
import { useTransition } from "react";

import { OBSERVATION_POINTS, type ObservationPoint } from "@/lib/gap/calendar";

type Props = {
  weekends: { id: string; label: string; long: boolean }[];
  weekendId: string;
  defaultWeekendId: string;
  observation: ObservationPoint;
};

const OBS_ORDER: ObservationPoint[] = ["sat12", "sun12", "sun19"];

export function WeekendPicker({ weekends, weekendId, defaultWeekendId, observation }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();

  function go(next: { weekend?: string; obs?: ObservationPoint }) {
    const w = next.weekend ?? weekendId;
    const o = next.obs ?? observation;
    const q = new URLSearchParams();
    if (w !== defaultWeekendId) q.set("weekend", w);
    if (o !== "sun19") q.set("obs", o);
    const qs = q.toString();
    startTransition(() => router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false }));
  }

  const selectClass =
    "w-full min-w-0 rounded-md border border-border bg-background px-2.5 py-1.5 text-sm text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent sm:w-auto";

  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end" aria-busy={pending}>
      <label className="flex min-w-0 flex-col gap-1 text-xs text-muted">
        Weekend
        <select
          data-testid="weekend-picker"
          className={selectClass}
          value={weekendId}
          disabled={pending}
          onChange={(e) => go({ weekend: e.target.value })}
        >
          {weekends.map((w) => (
            <option key={w.id} value={w.id}>
              {w.label}
              {w.id === defaultWeekendId ? " (latest complete)" : ""}
              {w.long ? " · long weekend" : ""}
            </option>
          ))}
        </select>
      </label>
      <label className="flex min-w-0 flex-col gap-1 text-xs text-muted">
        Weekend price observed at
        <select
          data-testid="obs-picker"
          className={selectClass}
          value={observation}
          disabled={pending}
          onChange={(e) => go({ obs: e.target.value as ObservationPoint })}
        >
          {OBS_ORDER.map((o) => (
            <option key={o} value={o}>
              {OBSERVATION_POINTS[o].label}
            </option>
          ))}
        </select>
      </label>
      {pending ? (
        <span role="status" className="text-xs text-muted sm:pb-2">
          Loading board…
        </span>
      ) : null}
    </div>
  );
}
