// The long pages ship their detail folded (v3 #6). Specs that check what is inside the folds open them all first,
// also for blocks that appear later (client navigation, the wallet result). fold.spec.ts does not use this.

import type { Page } from "@playwright/test";

export async function openFolds(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const open = () => {
      for (const d of document.querySelectorAll('details[data-testid^="fold-"], details[data-testid="card-details"]')) (d as HTMLDetailsElement).open = true;
    };
    new MutationObserver(open).observe(document, { childList: true, subtree: true });
    document.addEventListener("DOMContentLoaded", open);
  });
}
