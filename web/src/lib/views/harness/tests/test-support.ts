import { createPrompt, listPromptVersions } from "@/lib/catalog/agent-config/queries";
import { traceTurns } from "@/lib/ledger/schema";
import type { TraceSource } from "@/lib/views/evals/ports/trace-source";
import { fakeTraceSource, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { HARNESS_METHODS, type HarnessMethod } from "../methods";
import type { HarnessDb } from "../queries";
import type { CandidateDraft, HarnessTrainer } from "../trainer";
import type { HarnessCase, HarnessMethodId } from "../types";

/** A project's prompt and a dummy method, for the tests of the Harness optimizer. */

export const BASE_TEXT = "You are a support agent.";

export async function seedPrompt(
  db: HarnessDb,
): Promise<{ id: string; version: number; versionId: string }> {
  const live = await createPrompt(
    { projectId: PROJECT_ID, name: "support", text: BASE_TEXT, status: "published" },
    db,
  );
  if (!live.ok) throw new Error(`the prompt is not made: ${live.reason}`);
  const [version] = await listPromptVersions(PROJECT_ID, live.row.id, db);
  if (!version) throw new Error("the prompt has no version");
  return { id: live.row.id, version: live.row.version, versionId: version.id };
}

export type DummyState = { proposed: boolean; scores: Array<number | null> };

/** One step that scores its draft on the validation cases, then the draft. It keeps what it saw. */
export function dummyTrainer(
  method: HarnessMethodId,
  draft: CandidateDraft,
  seen: { train: HarnessCase[]; validation: HarnessCase[]; setups: number },
): HarnessTrainer<DummyState> {
  return {
    method,
    kind: draft.kind,
    async setup({ train, validation }) {
      seen.setups += 1;
      seen.train = [...train];
      seen.validation = [...validation];
      return { proposed: false, scores: [] };
    },
    async step(state, context) {
      if (state.scores.length > 0) return { state, next: "finalize" };
      const evaluation = await context.evaluate(context.validation, {
        prompt: draft.kind === "prompt" ? { text: draft.text } : null,
        playbook: draft.kind === "playbook" ? draft.playbook : null,
      });
      if (evaluation.status === "pending") {
        return { state: { ...state, proposed: true }, next: "wait" };
      }
      const rate = evaluation.status === "scored" ? evaluation.score.passRate : null;
      return { state: { proposed: true, scores: [rate] }, next: "continue" };
    },
    async finalize() {
      return draft;
    },
  };
}

/** The registry with these trainers. A method without one must not run in the test. */
export function methodsWith(
  trainers: Partial<Record<HarnessMethodId, HarnessTrainer>>,
): Record<HarnessMethodId, HarnessMethod> {
  const method = (id: HarnessMethodId): HarnessMethod => {
    const trainer = trainers[id];
    return {
      ...HARNESS_METHODS[id],
      trainer: () => {
        if (!trainer) throw new Error(`the test has no ${id}`);
        return trainer;
      },
    };
  };
  return { gepa: method("gepa"), ace: method("ace") };
}

export type SeedTurn = { session: string; minute: number; failed?: boolean; traceId?: string };

/** Closed turns of the project, a minute apart. Returns their ids, in order. */
export async function seedTurns(db: HarnessDb, turns: readonly SeedTurn[]): Promise<string[]> {
  const rows = await db
    .insert(traceTurns)
    .values(
      turns.map(({ session, minute, failed, traceId }) => {
        const at = new Date(Date.UTC(2026, 10, 1, 0, minute));
        return {
          projectId: PROJECT_ID,
          sessionId: session,
          turnKey: `otlp:${traceId ?? `trace-${minute}`}`,
          turnSource: "otlp",
          lane: "otlp",
          status: "closed",
          errorCount: failed ? 1 : 0,
          startedAt: at,
          endedAt: at,
          lastReceivedAt: at,
        };
      }),
    )
    .returning({ id: traceTurns.id });
  return rows.map(({ id }) => id);
}

/** What the traces of the project hold: each turn asks for its own order. */
export function harnessTraces(over: Partial<TraceSource> = {}): TraceSource {
  return fakeTraceSource({
    loadTurn: async (_projectId, turnId) => ({
      ask: `Where is the order of ${turnId}?`,
      messages: [],
      toolCalls: [],
    }),
    ...over,
  });
}
