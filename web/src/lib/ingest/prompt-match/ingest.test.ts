import assert from "node:assert/strict";
import { test } from "node:test";
import type { DecodedSpan } from "@/lib/ingest/otlp/types";
import { createPromptMatch, MAX_TEXTS_PER_BATCH } from "./ingest";
import type { PromptCandidate } from "./match";

const SUPPORT = "You are the support agent of Acme. Answer in two sentences.";
const stored: PromptCandidate[] = [
  { name: "support", version: 3, candidateId: null, text: SUPPORT, createdAt: new Date(0) },
];

const span = (
  id: string,
  attributes: DecodedSpan["attributes"],
  events: DecodedSpan["events"] = [],
) => ({ traceId: "t", spanId: id, attributes, events }) as unknown as DecodedSpan;

function harness(rows: PromptCandidate[] = stored) {
  let now = 0;
  const loads: string[] = [];
  const matcher = createPromptMatch({
    load: async (projectId) => {
      loads.push(projectId);
      return rows;
    },
    now: () => now,
  });
  return { matcher, loads, tick: (ms: number) => (now += ms) };
}

test("a batch without system text reads no prompt", async () => {
  const { matcher, loads } = harness();
  const out = await matcher.match("p1", [span("a", { "gen_ai.operation.name": "chat" })]);
  assert.equal(out.size, 0);
  assert.deepEqual(loads, []);
});

test("the prompts of a project are read once per minute, also when it has none", async () => {
  const { matcher, loads, tick } = harness([]);
  const system = { "gen_ai.system_instructions": SUPPORT };
  await matcher.match("p1", [span("a", system)]);
  await matcher.match("p1", [span("b", system)]);
  assert.deepEqual(loads, ["p1"]);
  tick(61_000);
  await matcher.match("p1", [span("c", system)]);
  assert.deepEqual(loads, ["p1", "p1"]);
});

test("the system text of a details event counts; a span the SDK named is left as it is", async () => {
  const { matcher } = harness();
  const out = await matcher.match("p1", [
    span("a", {}, [
      {
        name: "gen_ai.client.inference.operation.details",
        timeUnixMs: 0,
        attributes: { "gen_ai.system_instructions": SUPPORT },
      },
    ]),
    span("b", { "gen_ai.system_instructions": SUPPORT, "ratel.prompt.name": "support" }),
  ]);
  assert.deepEqual([...out.keys()], ["a"]);
  assert.deepEqual(out.get("a"), {
    "ratel.prompt.inferred_name": "support",
    "ratel.prompt.inferred_version": 3,
    "ratel.prompt.match": "text",
  });
});

test("a batch compares each distinct system text once, and at most a bounded number of them", async () => {
  const { matcher } = harness();
  const same = Array.from({ length: 50 }, (_, i) =>
    span(`s${i}`, { "gen_ai.system_instructions": SUPPORT }),
  );
  const out = await matcher.match("p1", same);
  assert.equal(out.size, 50);
  // Distinct texts past the bound are not compared: their spans keep no inferred version.
  const distinct = Array.from({ length: MAX_TEXTS_PER_BATCH + 5 }, (_, i) =>
    span(`d${i}`, { "gen_ai.system_instructions": `${SUPPORT} Call ${i}.` }),
  );
  const bounded = await matcher.match("p1", distinct);
  assert.equal(bounded.size, MAX_TEXTS_PER_BATCH);
});

test("a candidate match names the candidate, with no version", async () => {
  const { matcher } = harness([
    {
      name: "support",
      version: null,
      candidateId: "cand-1",
      text: SUPPORT,
      createdAt: new Date(0),
    },
  ]);
  const out = await matcher.match("p1", [span("a", { "gen_ai.system_instructions": SUPPORT })]);
  assert.deepEqual(out.get("a"), {
    "ratel.prompt.inferred_name": "support",
    "ratel.prompt.inferred_candidate": "cand-1",
    "ratel.prompt.match": "text",
  });
});
