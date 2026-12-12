"use client";

import { useLinkStatus } from "next/link";
import { pendingMarker } from "./link-selection";
import type { PendingReach } from "./pending-reach";

/**
 * Marks its link while the navigation the link started is loading: for the selection classes in
 * `link-selection.ts`, and with a `reach` also for the `DIM_FOR_*` classes in `pending-reach.ts`.
 * Render it inside a `next/link` Link.
 */
export function LinkPending({ reach }: { reach?: PendingReach }) {
  const { pending } = useLinkStatus();
  return pending ? <span hidden {...pendingMarker(reach)} /> : null;
}
