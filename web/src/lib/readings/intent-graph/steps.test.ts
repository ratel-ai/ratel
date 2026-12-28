import assert from "node:assert/strict";
import { test } from "node:test";
import { runNow, type Steps } from "@/lib/platform/paced";
import { compactIntentGraph, compactIntentGraphSteps } from "@/lib/readings/intent-graph/compact";
import {
  type FoldInput,
  foldEventsIntoGraph,
  foldEventsIntoGraphSteps,
} from "@/lib/readings/intent-graph/fold";
import type { FoldableEventRow } from "@/lib/readings/intent-graph/queries";
import type { IntentGraphDocument } from "@/lib/readings/intent-types/wire";

/**
 * The fold works on graphs of up to 5,000 clusters, in a process that also stores traces. Learning
 * a page and compacting the graph must offer pauses, or the process freezes for the whole page.
 */

const N = 40;
const NOW = 1_790_000_000_000;
const THINGS = ["invoice", "ticket", "report", "contract", "shipment"];

const rows: FoldableEventRow[] = Array.from({ length: N }, (_, i) => {
  const at = new Date(NOW + i);
  return {
    id: `e${i}`,
    type: "search",
    lane: "runtime",
    sourceId: null,
    sessionId: `s${i}`,
    turnId: `t${i}`,
    query: `update ${THINGS[i % 5]} for region${i}`,
    origin: "direct",
    toolId: null,
    skillId: null,
    topK: 5,
    tookMs: 1,
    baseHitIds: null,
    occurredAt: at,
    receivedAt: at,
    receivedAtRaw: at.toISOString(),
  };
});
const input: FoldInput = { rows, hits: new Map(), baseJson: null };

const graph: IntentGraphDocument = {
  v: 1,
  built_from_ts: NOW,
  rev: 1,
  intents: Array.from({ length: N }, (_, i) => ({
    id: `intent_${i}`,
    label: "",
    terms: [],
    members: [`update ${THINGS[i % 5]} status for region${i}`],
    support: 1,
    last_ts: 1,
    tools: { one_tool: 1 },
    skills: {},
  })),
};

function run<T>(steps: Steps<T>): { value: T; pauses: number } {
  let pauses = 0;
  let step = steps.next();
  while (!step.done) {
    pauses += 1;
    step = steps.next();
  }
  return { value: step.value, pauses };
}

test("the fold offers a pause at least once per event", () => {
  const { value, pauses } = run(foldEventsIntoGraphSteps(input));
  assert.equal(value.recorded, N);
  assert.ok(pauses >= N, `${pauses} pauses for ${N} events`);
});

test("compaction offers a pause at least once per cluster, and gives the same graph", () => {
  const { value, pauses } = run(compactIntentGraphSteps(graph, { pressure: true }));
  assert.ok(value.report.merged > 0);
  assert.ok(pauses >= N, `${pauses} pauses for ${N} clusters`);
  assert.deepEqual(value, compactIntentGraph(graph, { pressure: true }));
});

test("a fold that fails between pauses detaches its graph from the shared catalog", () => {
  const calls: string[] = [];
  const registry = (name: string) => ({
    experimentalEnableAdaptiveRanking: () => calls.push(`${name} on`),
    experimentalDisableAdaptiveRanking: () => calls.push(`${name} off`),
    searchWithOrigin: () => {
      throw new Error("search failed");
    },
  });
  const shadow = { plain: registry("plain"), boosted: registry("boosted") } as never;
  assert.throws(() => runNow(foldEventsIntoGraphSteps({ ...input, shadow })), /search failed/);
  assert.throws(() => foldEventsIntoGraph({ ...input, shadow }), /search failed/);
  assert.deepEqual(calls, ["boosted on", "boosted off", "boosted on", "boosted off"]);
});
