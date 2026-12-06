"use client";

import { useLinkStatus } from "next/link";
import { LINK_PENDING_ATTRIBUTE } from "./link-selection";

/**
 * Marks its link while the navigation the link started is loading, for the classes in
 * `link-selection.ts`. Render it inside a `next/link` Link.
 */
export function LinkPending() {
  const { pending } = useLinkStatus();
  return pending ? <span hidden {...{ [LINK_PENDING_ATTRIBUTE]: "" }} /> : null;
}
