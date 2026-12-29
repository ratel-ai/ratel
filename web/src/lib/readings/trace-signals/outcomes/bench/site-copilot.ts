/**
 * What each Site Copilot turn really came to, from the seed's own plan
 * (`planSiteCopilot`, `lib/console/seed/`). The caller passes the plan's
 * conversations: this module is a reading and must not import the console.
 *
 * The plan's `outcome` is wrong in two places, corrected here:
 *   - an RFI the agent says it created when `create_rfi` failed is marked
 *     answered: it failed;
 *   - an estimate the agent's next reply admits was a mistake ("I made a
 *     mistake in the first estimate") is not marked wrong: it was.
 */

export interface PlannedCall {
  tool: string;
  outcome: "ok" | "error" | "result_error";
}

export interface PlannedTurn {
  kind: string;
  ask: string;
  reply: string;
  outcome: "answered" | "failed" | "unanswerable" | "closing";
  wrong?: string;
  calls: readonly PlannedCall[];
}

export interface PlannedConversation {
  id: string;
  turns: readonly PlannedTurn[];
}

export interface LabelledTurn {
  /** `<conversation id>#<turn, from 0>`: the stored session and the turn's place in it. */
  id: string;
  sessionId: string;
  index: number;
  kind: string;
  ask: string;
  reply: string;
  okTools: string[];
  failedTools: string[];
  /** The corrected outcome of the plan. */
  outcome: PlannedTurn["outcome"];
  /** The turn gave a wrong answer. */
  wrong: boolean;
  /** The person got what they asked for, and it was right. */
  good: boolean;
  /** The turn follows up the task of the turn before it: a retry, a repeat or an objection. */
  sameTask: boolean;
}

/** The kinds of turn that continue the task before them. */
const FOLLOW_UPS: ReadonlySet<string> = new Set(["try_again", "asked_again", "correction"]);
const ADMITS_LAST_ESTIMATE = /^I made a mistake in the first estimate\b/;

export function labelledTurns(conversations: readonly PlannedConversation[]): LabelledTurn[] {
  return conversations.flatMap(({ id: sessionId, turns }) =>
    turns.map((turn, index): LabelledTurn => {
      const okTools = turn.calls.filter((call) => call.outcome === "ok").map((call) => call.tool);
      const failedTools = turn.calls
        .filter((call) => call.outcome !== "ok")
        .map((call) => call.tool);
      const neverCreated = turn.kind === "rfi_draft" && !okTools.includes("create_rfi");
      const outcome = neverCreated ? "failed" : turn.outcome;
      const wrong =
        turn.wrong !== undefined || ADMITS_LAST_ESTIMATE.test(turns[index + 1]?.reply ?? "");
      return {
        id: `${sessionId}#${index}`,
        sessionId,
        index,
        kind: turn.kind,
        ask: turn.ask,
        reply: turn.reply,
        okTools,
        failedTools,
        outcome,
        wrong,
        good: (outcome === "answered" || outcome === "closing") && !wrong,
        sameTask: index > 0 && FOLLOW_UPS.has(turn.kind),
      };
    }),
  );
}
