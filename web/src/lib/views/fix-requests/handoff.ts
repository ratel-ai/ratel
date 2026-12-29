import type { Fix } from "@/lib/views/fixes/types";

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

/**
 * Whether a card's call approves and publishes a tested Catalog prompt edit: `decide_fix_request`
 * with the outcome `approved` and `publish: true`. Its button says "Approve & publish" in Slack
 * and on the fix's page, and "Apply fix" on a card of the console with the publication beside it, so the person knows that the accept makes the candidate live. Pure, client-safe.
 */
export function isFixPublish(
  call: { operationId: string; params: Record<string, unknown> } | null | undefined,
): boolean {
  return (
    call?.operationId === "decide_fix_request" &&
    call.params.outcome === "approved" &&
    call.params.publish === true
  );
}

/** The version that a card's Approve & publish made live, from the card's stored result. */
export function publishedOf(result: unknown): { promptName: string; version: number } | null {
  if (typeof result !== "object" || result === null) return null;
  const published = (result as { published?: unknown }).published;
  if (typeof published !== "object" || published === null) return null;
  const { promptName, version } = published as { promptName?: unknown; version?: unknown };
  return typeof promptName === "string" && typeof version === "number"
    ? { promptName, version }
    : null;
}

/** What an "Approve & publish" makes live: the prompt and its next version. */
export type PublishTarget = { promptName: string; nextVersion: number };

/**
 * What approving the fix publishes: a Catalog prompt edit's candidate, as the prompt's next
 * version. Null for any other fix (a prompt in code goes by a pull request). Pure, client-safe.
 */
export function publishTargetOf(fix: Pick<Fix, "detail">): PublishTarget | null {
  const detail = fix.detail;
  if (detail?.source !== "prompt" || detail.target !== "catalog" || !detail.candidateId)
    return null;
  if (!/^\d+$/.test(detail.baseVersion)) return null;
  return { promptName: detail.promptName, nextVersion: Number(detail.baseVersion) + 1 };
}
