import type { ReactNode } from "react";
import { readConnectAccess } from "./access";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

/**
 * /connect, behind `agentConnect`, under the shared console shell. Off for all of the reader's
 * organizations, it is the console's not-found page, its header never drawn; the shell has already
 * streamed, so the status stays 200 and the page carries `noindex` (ADR 0023).
 */
export default async function ConnectGateLayout({ children }: { children: ReactNode }) {
  await readConnectAccess();
  return children;
}
