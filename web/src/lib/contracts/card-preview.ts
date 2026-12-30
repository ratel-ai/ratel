import type { ComponentType } from "react";
import type { CardLook } from "./card-look";

/**
 * The browser's card preview seam: a card of a project's agent drawn as a member sees it in
 * "Needs you", from words that are not a card yet (an edition's form). The core installs a loader
 * of its card component once, on the client (`components/console/agent/card-preview-seam.tsx`); an
 * edition reads it here. The preview makes no network call and its buttons do nothing.
 *
 * A loader, not the component: the card's code loads only on a page that asks for it.
 */

export type CardPreviewInput = {
  kind: "proposal" | "notification";
  severity: "info" | "low" | "medium" | "high" | "critical";
  title: string;
  summary: string;
  why?: string;
  evidence: readonly { label: string; value?: string }[];
  /** As the card stores it; the preview leaves out an item it cannot draw. */
  visual?: unknown;
  action?: { operationId: string; params: Record<string, unknown> };
};

export type CardPreviewProps = {
  card: CardPreviewInput;
  /** The project the card is for: its links name it. */
  projectId: string;
  /** When the card was made; now when absent. */
  createdAt?: string;
  /** The look of the cards; `plain` when absent. */
  look?: CardLook;
};

export type CardPreviewLoader = () => Promise<{ default: ComponentType<CardPreviewProps> }>;

let installed: CardPreviewLoader | null = null;

/** Install the core's card preview loader; `null` removes it. */
export function installCardPreview(loader: CardPreviewLoader | null): void {
  installed = loader;
}

/** The installed loader, or null when none is. */
export function cardPreviewLoader(): CardPreviewLoader | null {
  return installed;
}
