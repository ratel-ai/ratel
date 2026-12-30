import assert from "node:assert/strict";
import { test } from "node:test";
import { FIX_KINDS, type FixKind } from "@/lib/views/fixes/kinds";
import {
  type AgentFacts,
  agentMap,
  FIX_PARTS,
  type OpenRun,
  type PartId,
  type RunResult,
} from "./map-model";
import type { CaseResult } from "./types";

const FACTS: AgentFacts = {
  tasksLastWeek: 1240,
  hasTraces: true,
  prompt: { name: "support", version: 4, others: 0 },
  promptInTraces: null,
  playbook: null,
  skills: 6,
  tools: 24,
  llm: { models: ["claude-haiku-5-5"], costUsd: 0.0008, latencyMs: 5200 },
  callsPerTask: 3.14,
  scored: { passed: 47, runs: 100 },
};

const cases = (letters: string): CaseResult[] =>
  [...letters].map((letter, at) => ({
    caseId: String(at),
    result: letter === "p" ? "pass" : "fail",
  }));

/** A run that proved a gain: 8 cases better and none worse. */
function result(
  id: string,
  over: { run?: object; candidate?: object; ship?: object; after?: string } = {},
): RunResult {
  return {
    run: {
      id,
      projectId: "p1",
      promptId: "prompt-1",
      promptName: "support",
      outcomeCode: null,
      createdAt: new Date(0),
      finishedAt: new Date(0),
      ...over.run,
    },
    candidate: { id: `c-${id}`, kind: "prompt", ...over.candidate },
    arms: [
      { arm: "baseline", passRate: 0.2, caseResults: cases("ffffffffpp") },
      { arm: "prompt", passRate: 1, caseResults: cases(over.after ?? "pppppppppp") },
      { arm: "playbook", passRate: 1, caseResults: cases(over.after ?? "pppppppppp") },
    ],
    ship: { state: "ready", shipment: null, ...over.ship } as RunResult["ship"],
  };
}

const fix = (kind: FixKind) => ({
  id: `issue:${kind}`,
  kind,
  kindLabel: kind,
  title: `Do ${kind}`,
  why: "Seen in 14 tasks.",
});

function mapOf(over: Partial<Parameters<typeof agentMap>[0]> = {}) {
  const map = agentMap({
    projectId: "p1",
    facts: FACTS,
    results: [],
    openRun: null,
    fixes: [],
    ...over,
  });
  const part = (id: PartId) => {
    const found = map.parts.find((one) => one.id === id);
    assert.ok(found);
    return found;
  };
  return { map, part };
}

test("an agent with a prompt has each part with one fact", () => {
  const { map, part } = mapOf();
  assert.deepEqual(
    map.parts.map(({ id, fact, known }) => [id, fact.replaceAll("\u00a0", " "), known]),
    [
      ["prompt", "support, v4", true],
      ["playbook", "No lessons yet", false],
      ["skills", "6 skills", true],
      ["llm", "$0.00080, 5.2 s an answer", true],
      ["tools", "24 tools", true],
      ["calls", "3.1 for each task", true],
    ],
  );
  assert.equal(map.user, "1,240 tasks in 7 days");
  assert.equal(map.answer, "47% pass your scorers");
  assert.equal(part("prompt").href, "/project/p1/improvement/harness/parts/prompt");
});

test("with no prompt in the Catalog, the part says what the traces show", () => {
  const prompt = (promptInTraces: AgentFacts["promptInTraces"]) =>
    mapOf({ facts: { ...FACTS, prompt: null, promptInTraces } }).part("prompt");
  assert.deepEqual([prompt(null).fact, prompt(null).known], ["Not in the Catalog", false]);
  assert.deepEqual(
    [prompt("shared").fact, prompt("shared").known],
    ["In your traces, not in the Catalog", true],
  );
  assert.equal(prompt("missing").fact, "Your traces do not show it");
  // A run rewrites one prompt, so without one the part says so.
  assert.deepEqual([prompt(null).blocked, prompt("shared").blocked], [null, null]);
  assert.match(prompt("missing").blocked ?? "", /do not show the prompt\. Improve the playbook/);
  assert.match(prompt("differs").blocked ?? "", /different prompts\. Improve the playbook/);
  const learned = mapOf({
    facts: { ...FACTS, prompt: null, playbook: { version: 2, lessons: 1 } },
  });
  assert.equal(learned.part("playbook").fact, "1 lesson, v2");
});

test("what nobody saw is said in words, never as 0", () => {
  const { map, part } = mapOf({
    facts: {
      ...FACTS,
      hasTraces: false,
      tasksLastWeek: 0,
      skills: 0,
      tools: 0,
      callsPerTask: null,
      llm: null,
      scored: null,
    },
  });
  assert.equal(map.hasTraces, false);
  assert.equal(part("tools").fact, "No tools seen");
  assert.equal(part("calls").fact, "No tool calls seen");
  assert.equal(part("skills").fact, "No skills seen");
  assert.equal(part("llm").fact, "Your traces name no model");
  for (const text of [map.user, map.answer, ...map.parts.map(({ fact }) => fact)]) {
    assert.doesNotMatch(text, /\b0\b/);
  }
  const unread = mapOf({ facts: { ...FACTS, llm: "unread", scored: "unread" } });
  assert.match(unread.part("llm").fact, /could not be read/);
  assert.match(unread.map.answer, /could not be read/);
  const unpriced = mapOf({
    facts: { ...FACTS, llm: { models: ["m"], costUsd: null, latencyMs: null } },
  });
  assert.equal(unpriced.part("llm").fact, "Cost and time not known");
});

test("a fix waits on the part that it changes, with a link to it, or on no part", () => {
  const { map, part } = mapOf({ fixes: FIX_KINDS.map(fix) });
  assert.deepEqual(Object.keys(FIX_PARTS).sort(), [...FIX_KINDS].sort());
  assert.deepEqual(
    part("prompt").suggestions.map(({ title }) => title),
    ["Do prompt-edit"],
  );
  assert.equal(
    part("skills").suggestions[0]?.href,
    "/project/p1/improvement/fixes?peek=issue%3Askill",
  );
  assert.equal(part("playbook").suggestions.length, 0);
  const placed = map.parts.flatMap(({ suggestions }) => suggestions).length;
  assert.equal(placed, Object.values(FIX_PARTS).filter(Boolean).length);
  assert.equal(map.fixesComplete, true);
  assert.equal(mapOf({ fixes: null }).map.fixesComplete, false);
  assert.equal(mapOf({ fixesFailed: 1 }).map.fixesComplete, false);
});

test("a proven candidate waits on its part, and the newest one is the message", () => {
  const playbook = result("b", { run: { promptId: null }, candidate: { kind: "playbook" } });
  const { map, part } = mapOf({ results: [playbook, result("a")] });
  assert.equal(part("prompt").suggestions[0]?.text, "Passes 100% of the test, up from 20%.");
  assert.equal(part("prompt").suggestions[0]?.title, "New prompt for support is ready");
  assert.equal(part("playbook").suggestions[0]?.runId, "b");
  assert.equal(map.ready?.runId, "b");
});

test("a shipped, stale, unproven or unreliable candidate is no suggestion", () => {
  const none = (...results: RunResult[]) => {
    const { map } = mapOf({ results });
    assert.equal(map.ready, null);
    assert.ok(map.parts.every(({ suggestions }) => suggestions.length === 0));
  };
  const shipment = { version: 5 };
  none(result("shipped", { ship: { state: "live", shipment } }));
  none(result("stale", { ship: { state: "closed" } }));
  none(result("unproven", { after: "ppfffffffpp" }));
  none(result("unreliable", { run: { outcomeCode: "unreliable" } }));
  // With a newer playbook live, the older one is history.
  const kind = { candidate: { kind: "playbook" } };
  none(result("new", { ...kind, ship: { state: "live", shipment } }), result("old", kind));
  none(result("withdrawn", { ...kind, ship: { state: "ended", shipment } }));
});

test("a proven prompt that is not in the Catalog is a suggestion, because a person can copy it", () => {
  const traces = { run: { promptId: null, promptName: null }, ship: { state: "closed" } };
  const { map } = mapOf({ results: [result("new", traces), result("old", traces)] });
  assert.equal(map.ready?.title, "New prompt is ready");
  assert.equal(map.parts[0]?.suggestions.length, 1, "only the newest one counts");
  const old = { ...traces, ship: { state: "closed", changed: "playbook" } };
  assert.equal(mapOf({ results: [result("stale", old)] }).map.ready, null);
});

test("an open run shows on the part that it trains, with how far it is", () => {
  const split = { seed: "s", train: [], validation: [], test: Array(60).fill({}) };
  const open = (over: object) =>
    mapOf({
      openRun: {
        id: "r",
        projectId: "p1",
        part: "prompt",
        status: "training",
        methods: ["gepa"],
        split,
        agentAnswers: { training: 40, test: 0 },
        ...over,
      } as OpenRun,
    });
  assert.equal(open({}).part("prompt").work?.text, "40 of at most 60 answers");
  const scoring = open({ status: "scoring", agentAnswers: { training: 90, test: 30 } });
  assert.deepEqual(
    [scoring.part("prompt").work?.text, scoring.part("prompt").work?.share],
    ["30 of at most 120 test answers", 0.25],
  );
  assert.equal(open({ part: null, methods: ["ace"] }).part("playbook").work?.label, "Learning");
  const undecided = open({ status: "queued", part: null, methods: [] });
  assert.ok(undecided.map.parts.every(({ work }) => work === null));
});
