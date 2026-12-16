/**
 * Whether a card's call hands a fix to the person's coding agent (RTL-2300): `decide_fix_request`
 * with the outcome `handed_off`. Such a card asks no approval: it has no Reject on any surface (a
 * Dismiss is the member's own skip), and its accept is the hand-off. Pure, client-safe.
 */
export function isFixHandoff(
  call: { operationId: string; params: Record<string, unknown> } | null | undefined,
): boolean {
  return call?.operationId === "decide_fix_request" && call.params.outcome === "handed_off";
}
