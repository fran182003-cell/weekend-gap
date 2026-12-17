// A collapsed block with a one-line summary (v3 #6): long pages stay short on a phone, the detail is one tap away.
// Plain <details>: works without JavaScript, keyboard and screen readers get the native disclosure behaviour.

import type { ReactNode } from "react";

type Props = {
  testid: string;
  /** Short title, rendered as the heading text of the summary line. */
  title: ReactNode;
  /** What is inside, shown muted next to the title. */
  hint?: ReactNode;
  open?: boolean;
  children: ReactNode;
  id?: string;
  className?: string;
};

export function Fold({ testid, title, hint, open = false, children, id, className = "" }: Props) {
  return (
    <details id={id} data-testid={testid} open={open} className={`group rounded-lg border border-border bg-surface/40 ${className}`}>
      <summary className="flex cursor-pointer list-none flex-wrap items-baseline gap-x-3 gap-y-0.5 px-4 py-3 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
        <span aria-hidden className="font-mono text-xs text-accent transition-transform group-open:rotate-90">▶</span>
        <span className="text-base font-semibold">{title}</span>
        {hint ? <span className="hidden text-xs text-muted sm:inline">{hint}</span> : null}
        <span className="ml-auto text-[11px] text-muted group-open:hidden">show</span>
        <span className="ml-auto hidden text-[11px] text-muted group-open:inline">hide</span>
      </summary>
      <div className="space-y-4 px-4 pb-4">{children}</div>
    </details>
  );
}
