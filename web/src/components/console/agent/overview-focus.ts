import { HEADING } from "./pile";

/**
 * The focus goes to the setup card in front of an Overview, or to its heading when none is left. It
 * looks in that Overview alone: Next keeps the pages from before in the document, hidden.
 */
export function focusSetup(overview: ParentNode): void {
  const next =
    overview.querySelector<HTMLElement>("[data-top] [data-setup-card]") ??
    overview.querySelector<HTMLElement>(`[${HEADING}]`);
  next?.focus({ preventScroll: true });
}
