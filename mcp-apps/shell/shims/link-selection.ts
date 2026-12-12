/**
 * @ratel/design-system's link-selection inside a view (swapped in by scripts/build.mts).
 *
 * A view's links never navigate its own frame (shims/next-link.tsx: `useLinkStatus` is never
 * pending), so no link is ever marked pending and the selection that moves on click has nothing
 * to draw. The shim returns no classes, which keeps those classes and the CSS Tailwind would
 * build for them out of every view bundle.
 */

export const LINK_PENDING_ATTRIBUTE = "data-link-pending";
export const SELECTION_SCOPE = "";
export const SELECTION_BRANCH = "";

export function selectionLink(_current: boolean): string {
  return "";
}

export function selectionBorder(_current: boolean): string {
  return "";
}

export function selectionChip(_current: boolean): string {
  return "";
}

export function pendingMarker(): Record<string, string> {
  return {};
}

export function selectionMark(
  _kind: "icon" | "dot",
  _current: boolean,
  _within: "link" | "branch" = "link",
): string {
  return "";
}
