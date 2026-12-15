import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelReadDeps } from "@/lib/readings/trace-signals/outcomes/model-read";
import { type OutcomeRunDeps, recordOutcomes } from "@/lib/readings/trace-signals/outcomes/run";
import { outcomeRunDeps } from "@/lib/readings/trace-signals/outcomes/run-job";

/** The model questions' wiring: a configured key with room under the cap, or rule-only rows. */

const PROJECT = "11111111-1111-4111-8111-111111111111";
const BUDGET = { startedAt: 0, now: () => new Date(0), timeBudgetMs: 60_000 };

const modelDeps = (configured: boolean, maxAsks = 100): ModelReadDeps => ({
  ask: {
    client: configured
      ? {
          model: "closed-question-model",
          decide: async () => {
            throw new Error("not used");
          },
          decideBatch: async () => {
            throw new Error("not used");
          },
        }
      : null,
    loadVerdicts: async () => [],
    saveVerdicts: async () => undefined,
    maxAsks,
    maxTokens: 100_000,
    reasoning: "off",
  },
  loadMessages: async () => [],
  loadReplies: async () => new Map(),
  loadQueries: async () => new Map(),
});

test("the wiring: no key or a cap of zero means no model layer; a key puts the layer on", () => {
  const none = outcomeRunDeps(BUDGET, null);
  assert.deepEqual([none.readModel, none.questionsOff], [undefined, "no_key"]);
  const unconfigured = outcomeRunDeps(BUDGET, () => modelDeps(false));
  assert.deepEqual([unconfigured.readModel, unconfigured.questionsOff], [undefined, "no_key"]);
  const capped = outcomeRunDeps(BUDGET, () => modelDeps(true, 0));
  assert.deepEqual([capped.readModel, capped.questionsOff], [undefined, "cap_zero"]);
  const on = outcomeRunDeps(BUDGET, () => modelDeps(true));
  assert.equal(typeof on.readModel, "function");
  assert.equal(on.questionsOff, undefined);
});

/** A reading over no turns: only what decides whether the model layer runs. */
function emptyReading(over: Partial<OutcomeRunDeps>): OutcomeRunDeps {
  return {
    listPage: async () => ({ turns: [], nextCursor: null }) as never,
    loadBasis: async () =>
      ({
        basis: "none",
        blocked: "mixed_runs",
        excludedRuns: 0,
        since: null,
        mixed: true,
      }) as never,
    loadErrors: async () => new Map(),
    replaceTurnRows: async () => ({ written: 0, sessions: [] }),
    loadSessionTurns: async () => new Map(),
    replaceSessionRows: async () => 0,
    pageSize: 100,
    ...BUDGET,
    ...over,
  };
}
const window = {
  window: { start: new Date("2026-09-01T00:00:00Z"), end: new Date("2026-09-02T00:00:00Z") },
};

test("the summary records why the questions did not run: no key; with a key they run", async () => {
  const noKey = await recordOutcomes(PROJECT, window, emptyReading({}));
  assert.equal(noKey.stored.questionsOff, "no_key");

  const readModel: OutcomeRunDeps["readModel"] = async () => null;
  const on = await recordOutcomes(PROJECT, window, emptyReading({ readModel }));
  assert.equal(on.stored.questionsOff, undefined);
});
