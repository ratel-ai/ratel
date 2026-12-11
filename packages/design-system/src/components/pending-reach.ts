/**
 * A loading state shown where the work lands, not only where it started.
 *
 * The control that starts a load (a `useTransition`, or a link through `useLinkStatus`) renders a
 * hidden marker that names how far the load reaches: `Pending` (pending.tsx) or `LinkPending`
 * (link-pending.tsx). The area that reloads takes one of the `DIM_FOR_*` classes and dims from
 * that marker with `:has()`, so the control needs no prop or context to reach it.
 *
 * - `scope`: a new organization or project. The page and the rail's links dim.
 * - `page`: another page. The page dims.
 * - `body`: a control in the page's header (a period, a filter, a view) reloads what is under
 *   it. The page's `PageBody` dims, and the header stays as it is.
 * - `region`: one list or chart, inside the nearest `PENDING_REGION` group.
 *
 * `scope`, `page` and `body` key on the whole document (one page is shown at a time), because the rail also renders in the mobile
 * drawer, a portal outside any group. A region keys on its group: name a region only around the
 * controls and the content they reload, and don't nest two.
 *
 * A dim waits 150 ms, so a load that lands at once shows nothing, and it goes as soon as the
 * load lands. It never blocks the area: a click can start another load, which replaces this one.
 *
 * Pure, so tests can read it. Tailwind finds class names as written in the source, so every
 * selector here is a literal string.
 */

import { LINK_PENDING_ATTRIBUTE } from "./link-selection";

/** How far a load reaches. */
export type PendingReach = "scope" | "page" | "body" | "region";

/** The attribute each reach's marker sets. */
export const PENDING_ATTRIBUTES = {
  scope: "data-pending-scope",
  page: "data-pending-page",
  body: "data-pending-body",
  region: "data-pending-region",
} as const satisfies Record<PendingReach, string>;

/** The props of a link's marker: the selection marker, and its reach when it has one. */
export function pendingMarker(reach: PendingReach | undefined): Record<string, string> {
  return reach
    ? { [LINK_PENDING_ATTRIBUTE]: "", [PENDING_ATTRIBUTES[reach]]: "" }
    : { [LINK_PENDING_ATTRIBUTE]: "" };
}

/** On the element around a region's controls and the content they reload. */
export const PENDING_REGION = "group/region";

/** The page's content: dims while another page, organization or project loads. */
export const DIM_FOR_PAGE =
  "transition-opacity duration-160 [:root:has([data-pending-page])_&]:opacity-60 [:root:has([data-pending-page])_&]:delay-150 [:root:has([data-pending-scope])_&]:opacity-60 [:root:has([data-pending-scope])_&]:delay-150";

/** What belongs to the organization or project, outside the page (the rail's links). */
export const DIM_FOR_SCOPE =
  "transition-opacity duration-160 [:root:has([data-pending-scope])_&]:opacity-60 [:root:has([data-pending-scope])_&]:delay-150";

/** The page's body under its header (`PageBody` takes it): dims while a header control reloads it. */
export const DIM_FOR_BODY =
  "transition-opacity duration-160 [:root:has([data-pending-body])_&]:opacity-60 [:root:has([data-pending-body])_&]:delay-150";

/** The content of a region: dims while a control in its `PENDING_REGION` reloads it. */
export const DIM_FOR_REGION =
  "transition-opacity duration-160 group-has-[[data-pending-region]]/region:opacity-60 group-has-[[data-pending-region]]/region:delay-150";

/**
 * A region that dims as a whole (a list section with its pager and sort links inside): the group
 * and the dimmed content in one element. Don't put `DIM_FOR_REGION` inside it.
 */
export const DIMMING_REGION =
  "group/region transition-opacity duration-160 has-[[data-pending-region]]:opacity-60 has-[[data-pending-region]]:delay-150";
