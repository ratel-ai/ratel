/** The browser holds the old page while the new one comes, but never longer than this, in ms. */
const LONGEST_HOLD = 3_000;

/**
 * The landscape of the welcome folds into the first card of the Overview, with the View Transitions of
 * the browser (`welcome.css`). `go` starts the way to the next page. Without View Transitions, or with
 * reduced motion, the page changes as it does everywhere else.
 */
export function foldInto(go: () => void): void {
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!document.startViewTransition || calm) {
    go();
    return;
  }
  const root = document.documentElement;
  root.dataset.fold = "";
  const way = document.startViewTransition(async () => {
    go();
    await firstCard();
  });
  const end = () => {
    delete root.dataset.fold;
  };
  // A hold that is too long ends the movement, never the way to the page.
  way.ready.catch(() => {});
  way.finished.then(end, end);
}

/** The first card is on the page, or the wait is over. */
function firstCard(): Promise<void> {
  return new Promise((resolve) => {
    const isHere = () => document.querySelector("[data-front] [data-setup-card]") !== null;
    if (isHere()) return resolve();
    const seen = new MutationObserver(() => isHere() && done());
    const late = window.setTimeout(done, LONGEST_HOLD);
    function done() {
      seen.disconnect();
      window.clearTimeout(late);
      resolve();
    }
    seen.observe(document.body, { childList: true, subtree: true });
  });
}
