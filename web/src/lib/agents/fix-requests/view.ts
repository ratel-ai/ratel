import { getDb } from "@/lib/platform/db/client";
import type { FixTestView } from "@/lib/views/fix-tests/facts";
import type { Fix } from "@/lib/views/fixes/types";
import { loadFixFacts, stateOf } from "./inputs";
import type { FixRequestRow } from "./schema";
import type { Attention, FixStage } from "./stage";

/**
 * A fix's stage and requests as Improvements and MCP show them (RTL-2302): dates as ISO strings,
 * so the same shape reaches the browser and an MCP client.
 */

export type FixRequestView = {
  id: string;
  fixId: string;
  decision: "approve" | "input" | "handoff";
  status: "open" | "resolved" | "closed";
  outcome: "approved" | "rejected" | "input_given" | "handed_off" | null;
  closeReason: "obsolete" | "fix_left_review" | "withdrawn" | null;
  question: string;
  evidence: { label: string; value?: string }[];
  input: string | null;
  decidedBy: { id: string; name: string | null; via: string; at: string } | null;
  cardId: string | null;
  /** The fix's content key when the request opened: pass it back as `expectedKey`. */
  fixKey: string;
  createdAt: string;
  closedAt: string | null;
};

export type FixStageView = {
  stage: FixStage;
  attention: Attention[];
  /** The fix's content key now. */
  key: string;
  /** The open request that waits for a person, when one does. */
  pendingRequest: FixRequestView | null;
  /** Every request of the fix, newest first. */
  history: FixRequestView[];
  /**
   * The fix's sandbox test (RTL-2304): its method, its gates, the changed cases and the next
   * action. Null when the fix has no test. These are test results, not live metrics.
   */
  test: FixTestView | null;
};

/** Each open fix's stage and requests, by fix id. */
export async function loadFixStages(
  projectId: string,
  fixes: readonly Pick<Fix, "id" | "aliases">[],
  db: ReturnType<typeof getDb> = getDb(),
): Promise<Record<string, FixStageView>> {
  const facts = await loadFixFacts(projectId, db);
  const out: Record<string, FixStageView> = {};
  for (const fix of fixes) {
    const state = stateOf(fix, facts);
    const pending = state.open.find((row) => row.fixKey === state.key) ?? state.open[0] ?? null;
    out[fix.id] = {
      stage: state.stage,
      attention: state.attention,
      key: state.key,
      pendingRequest: pending ? requestView(pending) : null,
      history: state.history.map(requestView),
      test: state.test,
    };
  }
  return out;
}

export function requestView(row: FixRequestRow): FixRequestView {
  return {
    id: row.id,
    fixId: row.fixId,
    decision: row.decision as FixRequestView["decision"],
    status: row.status as FixRequestView["status"],
    outcome: (row.outcome as FixRequestView["outcome"]) ?? null,
    closeReason: (row.closeReason as FixRequestView["closeReason"]) ?? null,
    question: row.question,
    evidence: Array.isArray(row.evidence) ? (row.evidence as FixRequestView["evidence"]) : [],
    input: row.input,
    decidedBy:
      row.decidedBy && row.decidedAt
        ? {
            id: row.decidedBy,
            name: row.decidedByName,
            via: row.decidedVia ?? "ui",
            at: row.decidedAt.toISOString(),
          }
        : null,
    cardId: row.cardId,
    fixKey: row.fixKey,
    createdAt: row.createdAt.toISOString(),
    closedAt: row.closedAt?.toISOString() ?? null,
  };
}
