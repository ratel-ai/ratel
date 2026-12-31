/** The browser holds the old page while the new one comes, but never longer than this, in ms. */
const LONGEST_HOLD = 1_000;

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
  const from = location.pathname;
  const way = document.startViewTransition(async () => {
    go();
    await nextPage(from);
  });
  const end = () => {
    delete root.dataset.fold;
  };
  // A hold that is too long ends the movement, never the way to the page.
  way.ready.catch(() => {});
  way.finished.then(end, end);
}

/** The next page is there, with its first card or with none; or the wait is over. */
function nextPage(from: string): Promise<void> {
  return new Promise((resolve) => {
    const isHere = () =>
      document.querySelector("[data-front] [data-setup-card]") !== null ||
      // Until the Overview knows its cards, it shows the skeleton of its body.
      (location.pathname !== from && document.querySelector("[data-skeleton]") === null);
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
