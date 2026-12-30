import { ossHarnessTraining } from "@/lib/adapters/oss/harness-training";
import { createPrompt, listPromptVersions } from "@/lib/catalog/agent-config/queries";
import type { TraceMessageView } from "@/lib/ingest/otlp/content-view";
import { traceTurns } from "@/lib/ledger/schema";
import type { TraceSource } from "@/lib/views/evals/ports/trace-source";
import { fakeTraceSource, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { createScorer } from "@/lib/views/scorers/store";
import { checkDraft } from "@/lib/views/scorers/test-support";
import { HARNESS_METHODS, type HarnessMethod } from "../methods";
import type { RoundFunds } from "../month-budget";
import type { HarnessDb } from "../queries";
import type { HarnessTrainer, Proposal } from "../trainer";
import type { HarnessMethodId } from "../types";

/** Funds that no round can use up: the edition says yes, and an answer costs nothing. */
export const freeFunds: RoundFunds = {
  training: ossHarnessTraining,
  prices: async () => ({ answerUsd: 0, judgeUsdPerToken: 0, rules: 1 }),
  now: () => new Date(),
};

/** Approved eval rules of the project: checks that a person made. Returns their ids. */
export async function seedRules(
  db: HarnessDb,
  names: readonly string[] = ["Fast", "Cheap", "No error"],
  over: Partial<Parameters<typeof checkDraft>[0]> = {},
  { projectId = PROJECT_ID, actor = "user_1" } = {},
): Promise<string[]> {
  const ids: string[] = [];
  for (const name of names) {
    ids.push(await createScorer(projectId, checkDraft({ name, ...over }), actor, db));
  }
  return ids;
}

/** A project's prompt and a dummy method, for the tests of the Harness optimizer. */

export const BASE_TEXT = "You are a support agent.";

export async function seedPrompt(
  db: HarnessDb,
  projectId = PROJECT_ID,
): Promise<{ id: string; version: number; versionId: string }> {
  const live = await createPrompt(
    { projectId, name: "support", text: BASE_TEXT, status: "published" },
    db,
  );
  if (!live.ok) throw new Error(`the prompt is not made: ${live.reason}`);
  const [version] = await listPromptVersions(projectId, live.row.id, db);
  if (!version) throw new Error("the prompt has no version");
  return { id: live.row.id, version: live.row.version, versionId: version.id };
}

/** What a dummy method got. */
export type Seen = { train: string[]; hard: string[]; setups: number };
export const unseen = (): Seen => ({ train: [], hard: [], setups: 0 });

/** A method with one candidate. It keeps what it saw. */
export function dummyTrainer(
  method: HarnessMethodId,
  proposal: Proposal,
  seen: Seen,
): HarnessTrainer<null> {
  return {
    method,
    kind: proposal.kind,
    setup() {
      seen.setups += 1;
      return null;
    },
    async propose(state, { train, hard, attempts }) {
      seen.train = train.map((one) => one.case.id);
      seen.hard = hard.map((one) => one.case.id);
      return attempts.length === 0
        ? { next: "candidate", state, proposal }
        : { next: "end", state, reason: "The dummy has one candidate." };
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

/** What the traces of the project hold: each turn asks for its own order, and gets a vague answer. */
export function harnessTraces(over: Partial<TraceSource> = {}): TraceSource {
  return fakeTraceSource({
    loadTurn: async (_projectId, turnId) => ({
      ask: `Where is the order of ${turnId}?`,
      messages: [{ id: "m1", role: "assistant", text: "Soon." } as TraceMessageView],
      toolCalls: [],
    }),
    ...over,
  });
}
