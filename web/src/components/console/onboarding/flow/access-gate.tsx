import type { ReactNode } from "react";
import { composition } from "@/lib/composition";

/**
 * `node` inside the edition's access gate (`EditionUi.ConsoleAccessGate`, Cloud's waitlist), or
 * `node` alone when the edition has none. Call it where the content renders, not only in a layout
 * above it: Next renders a page beside its layouts, streams the page's payload even when a layout
 * shows something else, and a client navigation fetches the page alone. `/onboarding/<projectId>`
 * gates its card in the layout and each step in the page.
 */
export async function withConsoleAccessGate(node: ReactNode): Promise<ReactNode> {
  const Gate = (await composition.ui?.())?.ConsoleAccessGate;
  return Gate ? <Gate>{node}</Gate> : node;
}
