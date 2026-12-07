import assert from "node:assert/strict";
import { test } from "node:test";
import {
  contentWasTurnedOff,
  detectProfile,
  parseStoredProfile,
  resolveProfile,
  storedProfileOf,
  wordsMeasurable,
} from "@/lib/readings/trace-signals/project-profile";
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

test("Beluga MCP reads as an agent host with no words by design", () => {
  assert.deepEqual(detectProfile(BELUGA_MCP), { watch: "agent_host", content: "none_by_design" });
});

test("ratel-cloud-mcp reads as a tool server with no words by design", () => {
  assert.deepEqual(detectProfile(RATEL_CLOUD_MCP), {
    watch: "tool_server",
    content: "none_by_design",
  });
});

test("Cato reads as a chat whose words were turned off", () => {
  const profile = detectProfile(CATO);
  assert.deepEqual(profile, { watch: "conversational", content: "structure_only" });
  assert.equal(contentWasTurnedOff(profile!), true);
  assert.equal(wordsMeasurable(profile!), false);
});

test("Pillar reads as a chat that sends its words", () => {
  const profile = detectProfile(PILLAR);
  assert.deepEqual(profile, { watch: "conversational", content: "text" });
  assert.equal(contentWasTurnedOff(profile!), false);
});

test("a chat sending some of its words reads as partial", () => {
  const vibiz = {
    ...PILLAR,
    otel: { ...PILLAR.otel, modelCalls: 3928, modelCallsWithPrompt: 767 },
  };
  assert.deepEqual(detectProfile(vibiz), { watch: "conversational", content: "partial" });
});

test("a search gateway MCP server reads as a search gateway whose query is the ask", () => {
  assert.deepEqual(detectProfile(SEARCH_GATEWAY), { watch: "search_gateway", content: "text" });
});

test("Moonby and DeepTree: a chat that sends no conversation id is still a chat, not a pipeline", () => {
  // Census 2026-11-26: model calls, empty text, no session and no user on any span.
  const moonby: SetupCounts = {
    otel: otel({ modelCalls: 173, modelCallsWithPrompt: 0, toolRows: 158 }),
    sdk: NO_SDK,
  };
  assert.deepEqual(detectProfile(moonby), { watch: "conversational", content: "structure_only" });
});

test("model calls a system started, with no conversation and no user, read as a pipeline", () => {
  const job: SetupCounts = {
    otel: otel({ modelCalls: 200, modelCallsWithPrompt: 200, modelCallsSystemStarted: 196 }),
    sdk: NO_SDK,
  };
  assert.deepEqual(detectProfile(job), { watch: "pipeline", content: "text" });
  // The same calls inside conversations are a chat, whoever started them.
  const chat = { ...job, otel: { ...job.otel, modelCallsWithSession: 200 } };
  assert.equal(detectProfile(chat)?.watch, "conversational");
});

test("an agent host whose roots carry the ask has words", () => {
  const host: SetupCounts = {
    otel: otel({ spans: { ...NO_SPANS, roots: 10, agentRoots: 10, agentRootsWithAsk: 10 } }),
    sdk: NO_SDK,
  };
  assert.deepEqual(detectProfile(host), { watch: "agent_host", content: "text" });
});

test("an SDK-only project stays a chat, its words read from the turn scopes", () => {
  const sdk: SetupCounts = {
    otel: otel({ spans: undefined }),
    sdk: { ...NO_SDK, searches: 40, turns: 20, events: 120, userMessages: 0 },
  };
  assert.deepEqual(detectProfile(sdk), { watch: "conversational", content: "structure_only" });
  const withWords = { ...sdk, sdk: { ...sdk.sdk, userMessages: 20 } };
  assert.deepEqual(detectProfile(withWords), { watch: "conversational", content: "text" });
});

test("a window with nothing in it has no profile", () => {
  assert.equal(detectProfile({ otel: otel({}), sdk: NO_SDK }), null);
  assert.equal(storedProfileOf({ otel: otel({}), sdk: NO_SDK }), null);
});

test("the stored profile round-trips and junk reads as null", () => {
  const stored = storedProfileOf(BELUGA_MCP);
  assert.deepEqual(parseStoredProfile(JSON.parse(JSON.stringify(stored))), stored);
  assert.equal(
    parseStoredProfile({ version: 1, detected: { watch: "robot", content: "text" } }),
    null,
  );
  assert.equal(parseStoredProfile({ version: 2, detected: stored?.detected }), null);
  assert.equal(parseStoredProfile(null), null);
});

test("an override changes only the axes it sets", () => {
  const detected = detectProfile(BELUGA_MCP);
  assert.deepEqual(resolveProfile(detected, { watch: "tool_server", content: null }), {
    watch: "tool_server",
    content: "none_by_design",
    detected,
    overridden: true,
  });
  assert.deepEqual(resolveProfile(detected, null), {
    watch: "agent_host",
    content: "none_by_design",
    detected,
    overridden: false,
  });
  // An override that says what was detected is no override.
  assert.equal(resolveProfile(detected, { watch: "agent_host", content: null }).overridden, false);
  // Before any reading: the chat the console was built for.
  assert.deepEqual(resolveProfile(null, null), {
    watch: "conversational",
    content: "text",
    detected: null,
    overridden: false,
  });
});

test("an agent host is asked for agent names, run outcomes and argument hashes, never content", () => {
  const setup = buildSetupFacts(BELUGA_MCP);
  const keys = (s: ReturnType<typeof setupFactsFor>) => s?.facts.map((f) => f.key) ?? [];
  const host = setupFactsFor(setup, { watch: "agent_host", content: "none_by_design" });
  assert.deepEqual(keys(host).sort(), [
    "otel_agent_name",
    "otel_arg_hash",
    "otel_conversation_id",
    "otel_run_outcome",
    "otel_tool_spans",
    "otel_user_id",
  ]);
  const status = Object.fromEntries((host?.facts ?? []).map((f) => [f.key, f.status]));
  assert.equal(status.otel_agent_name, "partial");
  assert.equal(status.otel_run_outcome, "partial");
  assert.equal(status.otel_arg_hash, "off");
  // Without a profile (unreadable), the facts are what they were: no host facts.
  assert.deepEqual(keys(setupFactsFor(setup, null)).sort(), [
    "otel_content",
    "otel_conversation_id",
    "otel_model_calls",
    "otel_tool_definitions",
    "otel_tool_spans",
    "otel_trace_context",
    "otel_user_id",
  ]);
});

test("a chat is never asked for the host facts, a pipeline never for a conversation", () => {
  const setup = buildSetupFacts(CATO);
  const chat = setupFactsFor(setup, { watch: "conversational", content: "structure_only" });
  assert.equal(
    chat?.facts.some((f) => f.key === "otel_agent_name" || f.key === "otel_run_outcome"),
    false,
  );
  assert.equal(chat?.facts.find((f) => f.key === "otel_content")?.status, "off");
  const pipeline = setupFactsFor(setup, { watch: "pipeline", content: "structure_only" });
  assert.equal(
    pipeline?.facts.some((f) => f.key === "otel_conversation_id" || f.key === "otel_user_id"),
    false,
  );
});

test("a tool server keeps the trace context fact and is not asked for content", () => {
  const setup = buildSetupFacts(RATEL_CLOUD_MCP);
  const server = setupFactsFor(setup, { watch: "tool_server", content: "none_by_design" });
  const keys = server?.facts.map((f) => f.key) ?? [];
  assert.ok(keys.includes("otel_trace_context"));
  assert.ok(keys.includes("otel_arg_hash"));
  assert.ok(!keys.includes("otel_content"));
  assert.ok(!keys.includes("otel_tool_definitions"));
});

test("no kind (flows): a project without a model call is not asked for model calls, content or tool definitions", () => {
  const setup = buildSetupFacts(BELUGA_MCP);
  const keys = (s: ReturnType<typeof setupFactsFor>) => s?.facts.map((f) => f.key) ?? [];
  const steps = keys(setupFactsFor(setup, { watch: null, content: "none_by_design" }));
  for (const asked of ["otel_model_calls", "otel_content", "otel_tool_definitions"])
    assert.ok(!steps.includes(asked as never), asked);
  for (const host of ["otel_agent_name", "otel_run_outcome", "otel_arg_hash"])
    assert.ok(!steps.includes(host as never), `${host} is project profiles', not flows'`);
  const before = keys(setupFactsFor(setup, null));
  assert.ok(before.includes("otel_model_calls"), "flags off: asked as before #571");
});
