import assert from "node:assert/strict";
import { test } from "node:test";
import { runNow, type Steps } from "@/lib/platform/paced";
import { compactEngineSteps } from "@/lib/readings/intent-engine/compact";
import { foldAsksSteps } from "@/lib/readings/intent-engine/engine";
import { levelsSteps } from "@/lib/readings/intent-engine/levels";
import { distinguishingTermsSteps } from "@/lib/readings/intent-engine/naming";
import { VerbLexicon } from "@/lib/readings/intent-engine/text";
import type { EngineCluster } from "@/lib/readings/intent-types/engine-types";

/**
 * The job works on up to 2,000 clusters at once, in a process that also stores traces. Each part of
 * it must offer a pause at least once per cluster, or the process freezes for the whole part.
 */

const N = 60;
const NOW = 1_790_000_000_000;
const THINGS = ["invoice", "ticket", "report", "contract", "shipment", "meeting"];

function clusters(served: boolean): EngineCluster[] {
  const tools: Record<string, number> = served ? { one_tool: 1 } : {};
  return Array.from({ length: N }, (_, i) => ({
    uuid: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    id: `intent_${i}`,
    label: "",
    terms: [],
    members: [`update ${THINGS[i % 6]} number ${i} for region${i % 7}`],
    servedMembers: [],
    support: served ? 1 : 0,
    asks: 1,
    first_ts: 1,
    last_ts: 1,
    tools: { ...tools },
    skills: {},
    usage: {},
    sources: {},
    queryIntentId: null,
    dirty: false,
  }));
}

function pausesOf(steps: Steps<unknown>): number {
  let pauses = 0;
  while (!steps.next().done) pauses += 1;
  return pauses;
}

test("every part of the job offers a pause at least once per cluster", () => {
  const parts: [string, Steps<unknown>][] = [
    [
      "fold",
      foldAsksSteps({
        state: { clusters: clusters(false), nextGraphN: N },
        rows: [],
        hits: new Map(),
        now: NOW,
      }),
    ],
    ["compaction by wording", compactEngineSteps(clusters(false), NOW)],
    ["compaction of clusters that share one tool", compactEngineSteps(clusters(true), NOW)],
    ["labels", distinguishingTermsSteps(clusters(false).map((c) => c.members))],
    [
      "levels",
      levelsSteps(
        clusters(false).map((c) => ({ uuid: c.uuid, members: c.members, weight: 1, tools: [] })),
        [],
        new VerbLexicon(),
      ),
    ],
  ];
  for (const [name, steps] of parts) {
    const pauses = pausesOf(steps);
    assert.ok(pauses >= N, `${name}: ${pauses} pauses for ${N} clusters`);
  }
});

test("steps leave the given clusters as they were until they run", () => {
  const given = clusters(false);
  const steps = compactEngineSteps(given, NOW);
  assert.deepEqual(given, clusters(false));
  assert.ok(runNow(steps).clusters.length > 0);
});
