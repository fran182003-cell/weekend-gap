"use client";

// "Reveal Monday" toggle (A8): the Monday columns stay hidden until the user commits to a reading of the weekend.

type Props = { revealed: boolean; onReveal: () => void; onHide: () => void; openLabel: string };

export function RevealMonday({ revealed, onReveal, onHide, openLabel }: Props) {
  return revealed ? (
    <button
      type="button"
      data-testid="hide-monday"
      onClick={onHide}
      className="rounded-md border border-border px-3 py-1.5 text-sm text-muted transition-colors hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
    >
      Hide Monday
    </button>
  ) : (
    <button
      type="button"
      data-testid="reveal-monday"
      onClick={onReveal}
      className="rounded-md bg-accent px-3 py-1.5 text-sm font-semibold text-background shadow-sm transition-colors hover:bg-accent/85 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
    >
      Reveal Monday <span className="font-normal opacity-80">({openLabel})</span>
    </button>
  );
}
