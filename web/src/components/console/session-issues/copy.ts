import type { Tone } from "@ratel/design-system/badge";
import type { ProblemSeverity } from "@/lib/readings/trace-problems/types";
import { formatInteger, MISSING, NBSP } from "@/lib/synthesis/traces/v2/format";

/** The page's words and the few figures no shared formatter covers. Pure, so the server view and the client tables say the same. */

export const SESSION_ISSUES_TITLE = "Session issues";
export const SESSION_ISSUES_DESCRIPTION =
  "What goes wrong inside sessions: errors by cause, calls retried or repeated, slow calls and large inputs.";
/** Why a cost is missing, wherever one is. */
/** How a token figure was found, for its title. */
export const TOKENS_MEASURED = "Measured from the model calls sent with these sessions.";
export const TOKENS_ESTIMATED =
  "Estimated from the arguments the calls carried, about 4 bytes a token. No model calls were sent, so the context each round trip reads again is not counted.";

export const SEVERITY_TONE: Readonly<Record<ProblemSeverity, Tone>> = {
  high: "danger",
  medium: "warning",
  low: "neutral",
};

/** Argument size in decimal units, as the limits are set: "320 B", "48 KB", "1.2 MB". */
export function formatArgBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes <= 0)
    return MISSING;
  if (bytes < 1_000) return `${Math.round(bytes)}${NBSP}B`;
  if (bytes < 1_000_000) return `${formatInteger(bytes / 1_000)}${NBSP}KB`;
  return `${(Math.round(bytes / 100_000) / 10).toLocaleString("en-US")}${NBSP}MB`;
}

export const plural = (n: number, one: string, many = `${one}s`): string =>
  `${formatInteger(n)} ${n === 1 ? one : many}`;
