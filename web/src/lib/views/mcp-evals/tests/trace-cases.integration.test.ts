import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { traceTurns } from "@/lib/ledger/schema";
import type { TurnContent } from "../../evals/domain/from-turn";
import { evalCaseVersions } from "../../evals/schema";
import { sessionReplaySettings } from "../../session-replay/schema";
import { createServerEval, serverEvalSchema, suggestCases } from "../service";
import { fieldEquals, OTHER_PROJECT_ID, PROJECT_ID, SERVER_KEY, setup } from "./support";

const T1 = randomUUID();
const T2 = randomUUID();
const call = (name: string, args: unknown, earlier = false, spanId = "ours") => ({
  id: randomUUID(),
  name,
  arguments: args,
  result: "late",
  spanId,
  durationMs: 1,
  statusCode: 1,
  earlier,
});
const turn = (ask: string, toolCalls: TurnContent["toolCalls"]): TurnContent => ({
  ask,
  messages: [],
  toolCalls,
  conversation: {
    earlier: [{ role: "user", text: "Hi" }],
    ask,
    answer: "It is late.",
  },
});
const TURNS: Record<string, TurnContent> = {
  [T1]: turn("Where is A200?", [
    call("mcp__orders__get_order", { id: "A200" }),
    call("get_order", { id: "A200" }),
    call("get_order", { id: "OLD" }, true),
    call("send_mail", { to: "x" }),
    // A tool of another server with the same name, and a call whose arguments nobody recorded.
    call("mcp__archive__get_order", { id: "PRIVATE" }, false, "theirs"),
    call("get_order", null),
  ]),
  [T2]: turn("Where is A200?", [call("get_order", { id: "A100" })]),
};

async function harness() {
  const asked: string[] = [];
  const made = await setup({
    traceCases: {
      serverTraces: async (_, serverKey) => {
        asked.push(serverKey);
        return ["one", "two", "no-turn"].map((traceId) => ({ traceId, spanIds: ["ours"] }));
      },
      turnsOfTraces: async () =>
        new Map([
          ["one", T1],
          ["two", T2],
        ]),
      loadTurn: async (_, id) => TURNS[id] ?? null,
    },
  });
  const consent = (readContent: boolean) =>
    made.db
      .insert(sessionReplaySettings)
      .values({ projectId: PROJECT_ID, readContent })
      .onConflictDoUpdate({ target: sessionReplaySettings.projectId, set: { readContent } });
  return { ...made, asked, consent };
}

test("no trace is read before a person turned on content reading", async () => {
  const { deps, serverId, asked, consent } = await harness();
  for (const setting of [null, false]) {
    if (setting !== null) await consent(setting);
    const refused = await suggestCases(PROJECT_ID, serverId, "mcp_task", deps);
    assert.ok(!refused.ok && refused.reason === "no_content_access");
  }
  assert.deepEqual(asked, []);
});

test("the traces suggest the requests, and the calls of the tools of the server", async () => {
  const { deps, serverId, asked, consent } = await harness();
  await consent(true);
  const tasks = await suggestCases(PROJECT_ID, serverId, "mcp_task", deps);
  assert.ok(tasks.ok);
  // The same request of two turns is one case.
  assert.deepEqual(tasks.cases, [
    {
      turnId: T1,
      name: `Turn ${T1.slice(0, 8)}`,
      input: "Where is A200?",
      earlierTurns: [{ role: "user", text: "Hi" }],
      answer: "It is late.",
    },
  ]);
  const calls = await suggestCases(PROJECT_ID, serverId, "mcp_call", deps);
  assert.ok(calls.ok);
  assert.deepEqual(
    calls.cases.map(({ input }) => input),
    [
      { tool: "get_order", arguments: { id: "A200" } },
      { tool: "get_order", arguments: { id: "A100" } },
    ],
  );
  assert.deepEqual(asked, [SERVER_KEY, SERVER_KEY]);
  const other = await suggestCases(OTHER_PROJECT_ID, serverId, "mcp_call", deps);
  assert.ok(!other.ok && other.reason === "not_found");
});

test("a chosen case keeps its turn, which must be of the project, and needs the consent", async () => {
  const { db, deps, serverId, consent } = await harness();
  const evalOf = (turnId: string, name: string) => ({
    ...serverEvalSchema.parse({
      kind: "mcp_task",
      name,
      rows: [{ name: "one", input: "Where is A200?", turnId }],
    }),
    scorers: [fieldEquals("x", "y")],
  });
  const make = (turnId: string, name = "Orders") =>
    createServerEval(PROJECT_ID, serverId, "ana", evalOf(turnId, name), deps);
  const early = await make(T1);
  assert.ok(!early.ok && early.reason === "no_content_access");
  await consent(true);
  const foreign = await make(T1);
  assert.ok(!foreign.ok && foreign.reason === "not_found");
  const at = new Date();
  await db.insert(traceTurns).values({
    id: T1,
    projectId: PROJECT_ID,
    sessionId: "s",
    turnKey: "otlp:one",
    turnSource: "otlp",
    lane: "otlp",
    startedAt: at,
    endedAt: at,
    lastReceivedAt: at,
  });
  const made = await make(T1);
  assert.ok(made.ok);
  const versions = await db.select({ turn: evalCaseVersions.sourceTurnId }).from(evalCaseVersions);
  assert.deepEqual(versions, [{ turn: T1 }]);
});

test("a case too large for a row is no suggestion, and earlier turns need their turn", async () => {
  const { deps, serverId, consent } = await harness();
  await consent(true);
  const text = "x".repeat(300_000);
  deps.traceCases.loadTurn = async () => ({
    ...turn("Where?", []),
    conversation: { earlier: [{ role: "user", text }], ask: "Where?", answer: "Here." },
  });
  const suggested = await suggestCases(PROJECT_ID, serverId, "mcp_task", deps);
  assert.ok(suggested.ok);
  assert.deepEqual(suggested.cases, []);
  const input = serverEvalSchema.parse({
    kind: "mcp_task",
    name: "Orders",
    rows: [{ name: "one", input: "Where?", earlierTurns: [{ role: "user", text: "Hi" }] }],
  });
  const scorers = [fieldEquals("x", "y")];
  const refused = await createServerEval(PROJECT_ID, serverId, "ana", { ...input, scorers }, deps);
  assert.ok(!refused.ok && refused.reason === "invalid");
});
