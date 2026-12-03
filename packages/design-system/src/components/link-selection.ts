/**
 * A nav whose selection moves on click: the clicked link looks selected while its page loads,
 * instead of when the next page has rendered.
 *
 * `LinkPending` (link-pending.tsx) puts a hidden marker inside a link while the navigation it
 * started is pending (Next's `useLinkStatus`). These classes style from that marker with `has-`
 * and `group-has-`: the marked link takes the selected look at once, and the current link lets
 * go of it while another one in the same scope is pending. `aria-current` stays on the page
 * actually shown until the new one lands.
 *
 * Pure, so tests can read it. Tailwind finds class names as written in the source, so every
 * selector here is a literal string, never built from the constants.
 */

/** The attribute `LinkPending` sets on its marker. */
export const LINK_PENDING_ATTRIBUTE = "data-link-pending";

/** On the element around every link that shares one selection (a TabNav, the whole rail). */
export const SELECTION_SCOPE = "group/selection";

/** On the element around a rail group: its row and its sub-pages count as one place. */
export const SELECTION_BRANCH = "group/branch";

const LINK_PENDING =
  "group/link has-[[data-link-pending]]:bg-selected has-[[data-link-pending]]:text-fg";
const LINK_RELEASED =
  "group-has-[[data-link-pending]]/selection:not-has-[[data-link-pending]]:bg-transparent group-has-[[data-link-pending]]/selection:not-has-[[data-link-pending]]:text-fg-muted";

/**
 * A link's surface: every link takes the selected surface while its navigation is pending; the
 * current one also lets go of it while another link in the scope is pending.
 */
export function selectionLink(current: boolean): string {
  return current ? `${LINK_PENDING} ${LINK_RELEASED}` : LINK_PENDING;
}

const MARKS = {
  icon: {
    link: {
      pending: "group-has-[[data-link-pending]]/link:text-accent-glyph",
      released:
        "group-has-[[data-link-pending]]/selection:group-not-has-[[data-link-pending]]/link:text-fg-subtle",
    },
    branch: {
      pending: "group-has-[[data-link-pending]]/branch:text-accent-glyph",
      released:
        "group-has-[[data-link-pending]]/selection:group-not-has-[[data-link-pending]]/branch:text-fg-subtle",
    },
  },
  dot: {
    link: {
      pending: "group-has-[[data-link-pending]]/link:bg-accent-mark",
      released:
        "group-has-[[data-link-pending]]/selection:group-not-has-[[data-link-pending]]/link:bg-line-strong",
    },
    branch: {
      pending: "group-has-[[data-link-pending]]/branch:bg-accent-mark",
      released:
        "group-has-[[data-link-pending]]/selection:group-not-has-[[data-link-pending]]/branch:bg-line-strong",
    },
  },
} as const;

/**
 * The selection mark inside a link (the rail's icon or dot), the only color on the rail: it
 * lights while its own link (`link`) or anything in its rail group (`branch`) is pending, and
 * the current one dims while the pending link is elsewhere in the scope.
 */
export function selectionMark(
  kind: "icon" | "dot",
  current: boolean,
  within: "link" | "branch" = "link",
): string {
  const mark = MARKS[kind][within];
  return current ? `${mark.pending} ${mark.released}` : mark.pending;
}
