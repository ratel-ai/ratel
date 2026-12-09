import assert from "node:assert/strict";
import { test } from "node:test";
import { contentWasTurnedOff, wordsMeasurable } from "@/lib/readings/trace-signals/project-profile";
import { contentSeen } from "@/lib/readings/trace-signals/run-steps/content";
import {
  buildSetupFacts,
  type SetupCounts,
  type SpanShapeCounts,
  setupFactsFor,
} from "@/lib/readings/trace-signals/setup-facts";

/** Fixtures shaped like the real projects of the 2026-11-26 census (counts only). */

const NO_SPANS: SpanShapeCounts = {
  roots: 0,
  agentRoots: 0,
  agentRootsWithAsk: 0,
  rootsWithRunOutcome: 0,
  rootsWithRunAttrs: 0,
  searchSpans: 0,
  searchSpansWithQuery: 0,
  toolSpans: 0,
  toolSpansWithAgentName: 0,
};

const NO_SDK: SetupCounts["sdk"] = {
  searches: 0,
  searchesWithQuery: 0,
  turns: 0,
  declaredTurns: 0,
  turnsWithTools: 0,
  userMessages: 0,
  events: 0,
  eventsWithUser: 0,
};

function otel(overrides: Partial<SetupCounts["otel"]>): SetupCounts["otel"] {
  return {
    toolRows: 0,
    toolRowsWithSession: 0,
    toolRowsWithUser: 0,
    toolRowsWithResult: 0,
    modelCalls: 0,
    modelCallsWithPrompt: 0,
    modelCallsWithMenu: 0,
    spans: NO_SPANS,
    ...overrides,
  };
}

/** Beluga MCP: an `invoke_agent claude|codex` root and the calls it made, no model spans, no words. */
const BELUGA_MCP: SetupCounts = {
  otel: otel({
    toolRows: 6559,
    toolRowsWithSession: 6543,
    toolRowsWithUser: 6559,
    spans: {
      ...NO_SPANS,
      roots: 1065,
      agentRoots: 1065,
      rootsWithRunOutcome: 520,
      rootsWithRunAttrs: 560,
      toolSpans: 6558,
      toolSpansWithAgentName: 4590,
    },
  }),
  sdk: NO_SDK,
};

/** ratel-cloud-mcp: an MCP server without trace context, each `execute_tool` its own trace. */
const RATEL_CLOUD_MCP: SetupCounts = {
  otel: otel({
    toolRows: 2245,
    toolRowsWithSession: 79,
    toolRowsWithResult: 2127,
    toolRowsWithArgHash: 2245,
    rootToolRows: 2245,
    rootToolRowsWithSession: 79,
    spans: { ...NO_SPANS, roots: 2245, toolSpans: 2245 },
  }),
  sdk: NO_SDK,
};

/** Cato: model calls with user and assistant slots whose text is empty (capture off). */
const CATO: SetupCounts = {
  otel: otel({
    toolRows: 341,
    toolRowsWithSession: 341,
    modelCalls: 300,
    modelCallsWithPrompt: 0,
    modelCallsWithSession: 300,
    modelCallsWithUser: 300,
    spans: { ...NO_SPANS, roots: 73, agentRoots: 73, toolSpans: 341 },
  }),
  sdk: NO_SDK,
};

/** Pillar: a chat that sends its words (10,458 of 10,487 model calls). */
const PILLAR: SetupCounts = {
  otel: otel({
    toolRows: 31439,
    toolRowsWithSession: 31439,
    modelCalls: 10487,
    modelCallsWithPrompt: 10458,
    modelCallsWithSession: 10487,
    modelCallsWithUser: 10487,
    spans: { ...NO_SPANS, roots: 1557, agentRoots: 1557, toolSpans: 31439 },
  }),
  sdk: NO_SDK,
};

/** A search gateway MCP server: Ratel search spans with their queries only. */
const SEARCH_GATEWAY: SetupCounts = {
  otel: otel({
    spans: { ...NO_SPANS, roots: 928, searchSpans: 83, searchSpansWithQuery: 83 },
  }),
  sdk: NO_SDK,
};

/** What content the traces hold, as `runSteps` reads it (ADR-0020): from the stored setup facts. */
const seen = (counts: SetupCounts) => contentSeen(buildSetupFacts(counts));

test("Beluga MCP and ratel-cloud-mcp hold no model call: no message to capture", () => {
  assert.equal(seen(BELUGA_MCP), "none_by_design");
  assert.equal(seen(RATEL_CLOUD_MCP), "none_by_design");
});

test("Cato sends its model calls with the words turned off", () => {
  assert.equal(seen(CATO), "structure_only");
  assert.ok(contentWasTurnedOff({ content: "structure_only" }));
});

test("Pillar sends its words; a chat sending some of them reads as partial", () => {
  assert.equal(seen(PILLAR), "text");
  const someWordsSent = {
    ...PILLAR,
    otel: { ...PILLAR.otel, modelCalls: 3928, modelCallsWithPrompt: 767 },
  };
  assert.equal(seen(someWordsSent), "partial");
  assert.ok(wordsMeasurable({ content: "partial" }));
});

test("Moonby and DeepTree: model calls with empty text read as capture off", () => {
  const moonby: SetupCounts = {
    otel: otel({ modelCalls: 173, modelCallsWithPrompt: 0, toolRows: 158 }),
    sdk: NO_SDK,
  };
  assert.equal(seen(moonby), "structure_only");
});

test("a search gateway with only search spans: nothing known, it reads as before", () => {
  assert.equal(seen(SEARCH_GATEWAY), null);
});

test("an SDK-only project reads its words from the turn scopes", () => {
  const sdk: SetupCounts = {
    otel: otel({ spans: undefined }),
    sdk: { ...NO_SDK, searches: 40, turns: 20, events: 120, userMessages: 0 },
  };
  assert.equal(seen(sdk), "structure_only");
  assert.equal(seen({ ...sdk, sdk: { ...sdk.sdk, userMessages: 20 } }), "text");
});

test("a window with nothing in it: nothing known, the pages read as before", () => {
  assert.equal(seen({ otel: otel({}), sdk: NO_SDK }), null);
});

test("without a model call, nobody is asked for model calls, content or tool definitions", () => {
  const keys = (s: ReturnType<typeof setupFactsFor>) => s?.facts.map((f) => f.key) ?? [];
  const setup = buildSetupFacts(BELUGA_MCP);
  const steps = keys(setupFactsFor(setup, { content: "none_by_design" }));
  for (const asked of ["otel_model_calls", "otel_content", "otel_tool_definitions"])
    assert.ok(!steps.includes(asked as never), asked);
  const before = keys(setupFactsFor(setup, null));
  assert.ok(before.includes("otel_model_calls"), "flows off: asked as before #571");
});

test("a chat with capture off is still asked for content", () => {
  const keys = setupFactsFor(buildSetupFacts(CATO), { content: "structure_only" })?.facts.map(
    (f) => f.key,
  );
  assert.ok(keys?.includes("otel_content"));
});
