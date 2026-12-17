// Legal notice. Two variants:
// - "band": fixed strip at the bottom of every page (rendered once in the layout).
// - "block": boxed notice next to each ticket / exposure card.

export const DISCLAIMER_TEXT =
  "Weekend Gap is a trading tool to decide, size and cost a weekend trade. Nothing here is financial advice. Historical statistics are not predictions. Tokenized stocks carry issuer, liquidity and pause risk.";

type Props = { variant?: "band" | "block"; className?: string };

export function Disclaimer({ variant = "band", className = "" }: Props) {
  if (variant === "block") {
    return (
      <aside
        data-testid="disclaimer"
        role="note"
        className={`rounded-md border border-warn/30 bg-warn/5 px-3 py-2 text-xs leading-relaxed text-warn ${className}`}
      >
        {DISCLAIMER_TEXT}
      </aside>
    );
  }
  return (
    <aside
      data-testid="disclaimer"
      role="note"
      aria-label="Legal notice"
      className={`fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 px-4 py-1.5 text-center text-[11px] leading-snug sm:py-2 text-muted backdrop-blur sm:text-xs ${className}`}
    >
      <span className="font-semibold text-foreground/80">Not financial advice.</span>{" "}
      {/* One line on phones (full text stays for screen readers); the whole notice from sm up. */}
      <span className="sm:hidden" aria-hidden="true">
        Past statistics are not predictions.
      </span>
      <span className="sr-only sm:not-sr-only">{DISCLAIMER_TEXT}</span>
    </aside>
  );
}
