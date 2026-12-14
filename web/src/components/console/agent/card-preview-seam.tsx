"use client";

import { installCardPreview } from "@/lib/contracts/card-preview";

// Installed when this module loads in the browser. A loader: the card's code loads only on a page
// that draws a preview.
installCardPreview(() => import("./AgentCardPreview"));

/**
 * The card preview seam (`lib/contracts/card-preview.ts`): the root layout renders it, so an
 * edition's page can draw the core's card as a member sees it. It renders nothing.
 */
export function CardPreviewSeam() {
  return null;
}
