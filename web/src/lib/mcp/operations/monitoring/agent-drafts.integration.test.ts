import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { TextModel } from "@/lib/contracts/models";
import type { McpErrorBody as DispatchFailure } from "@/lib/mcp/errors";
import { assembleOperations } from "@/lib/mcp/operations";
import { fakeTextModel } from "@/lib/readings/models/fake";
import * as alertStore from "@/lib/views/alerts/store";
import { ASK_LIMITS } from "@/lib/views/ask/limits";
import { askRequests } from "@/lib/views/ask/schema";
import { listEarlierAsks } from "@/lib/views/ask/store";
import { agentDraftOperations } from "./agent-drafts";
import { KEY_AUTH, type Monitoring, monitoring, PROJECT } from "./test-support";

const SLOW = {
  name: "Runs get slow",
  measure: "latency",
  aggregation: "p95",
  operator: "above",
  threshold: 8000,
  windowMinutes: 15,
};
const SCORER = {
  name: "Confirms before refunds",
  criteria: "The agent confirms the order number before it refunds anything.",
};

let m: Monitoring;
let current: TextModel | null;
let asked: { system: string; user: string }[];
let flagOn = true;

beforeEach(async () => {
  asked = [];
  current = fakeTextModel({
    reply: (request) => {
      asked.push({ system: request.system, user: request.user });
      return JSON.stringify(request.system.includes("scorer") ? SCORER : SLOW);
    },
  });
  flagOn = true;
  m = await monitoring((deps) =>
    agentDraftOperations(
      () => ({ model: current, db: deps.db() as never }),
      async () => flagOn,
    ),
  );
});

test("draft_alert turns words into a whole alert on a metric, and saves no alert", async () => {
  const data = await m.data<{
    draft: {
      name: string;
      threshold: number;
      windowMinutes: number;
      query: { kind: string; form?: { measures: { measure: string }[] } };
    };
    summary: string;
  }>("draft_alert", { words: "Tell me when p95 latency passes 8 seconds" });
  assert.equal(data.draft.name, "Runs get slow");
  assert.equal(data.draft.threshold, 8000);
  assert.equal(data.draft.windowMinutes, 15);
  assert.equal(data.draft.query.kind, "sql");
  assert.equal(data.draft.query.form?.measures[0]?.measure, "latency");
  assert.match(data.summary, /Latency p95 is above 8\s?s over 15 minutes/);
  assert.equal(asked[0]?.user, "Tell me when p95 latency passes 8 seconds");
  assert.deepEqual(await alertStore.listAlertRules(PROJECT, m.db as never), []);
});

test("draft_scorer turns words into a name and criteria, and saves no scorer", async () => {
  const data = await m.data<{ draft: { name: string; criteria: string } }>("draft_scorer", {
    words: "A support agent for an online shop",
  });
  assert.deepEqual(data.draft, SCORER);
});

test("each draft is an ask of the day's limits, with what it cost, and never an earlier ask of a widget draft", async () => {
  await m.data("draft_alert", { words: "errors pass 5%" });
  await m.data("draft_scorer", { words: "a shop's support agent" });
  const rows = await m.db.select().from(askRequests);
  assert.deepEqual(rows.map((row) => row.target).sort(), ["alert", "scorer"]);
  assert.ok(rows.every((row) => row.draft === null && row.inputTokens > 0));
  assert.deepEqual(await listEarlierAsks(PROJECT, null, 10, m.db as never), []);
});

test("an answer that is no alert says so in words and names no query", async () => {
  current = fakeTextModel({ reply: () => JSON.stringify({ ...SLOW, measure: "nothing" }) });
  const failed = (await m.call("draft_alert", { words: "something odd" })) as DispatchFailure;
  assert.equal(failed.ok, false);
  assert.match(failed.message, /Say it in other words/);
  assert.doesNotMatch(failed.message, /rql|select|sql/i);
});

test("the fake model of a local run gives a draft: every field of the answer is a closed choice", async () => {
  current = fakeTextModel();
  const data = await m.data<{ draft: { name: string } }>("draft_alert", { words: "anything" });
  assert.ok(data.draft.name.length > 0);
});

test("without a model the drafts say the deployment has none", async () => {
  current = null;
  for (const id of ["draft_alert", "draft_scorer"]) {
    const failed = (await m.call(id, { words: "errors pass 5%" })) as DispatchFailure;
    assert.equal(failed.error, "unavailable", id);
    assert.match(failed.message, /model/);
  }
});

test("the drafts call a model: they need mcp:write and the onboarding tools, and one person has a limit per minute", async () => {
  for (const operation of agentDraftOperations()) assert.equal(operation.mutates, true);
  const ids = (options: Parameters<typeof assembleOperations>[0]) =>
    assembleOperations(options).map(({ id }) => id);
  assert.ok(!ids({ includeWrites: false, onboarding: true }).includes("draft_alert"));
  assert.ok(!ids({ onboarding: false }).includes("draft_alert"), "behind onboardingFlow");
  assert.ok(ids({ onboarding: true }).includes("draft_scorer"));

  for (let index = 0; index < ASK_LIMITS.draftsPerPersonPerMinute; index += 1)
    await m.data("draft_alert", { words: `errors pass ${index}%` });
  const limited = (await m.call("draft_scorer", { words: "one more" })) as DispatchFailure;
  assert.equal(limited.error, "rate_limited");
  assert.equal(asked.length, ASK_LIMITS.draftsPerPersonPerMinute);

  if (KEY_AUTH.kind !== "api-key") return;
  const refused = (await m.call(
    "draft_alert",
    { words: "errors pass 5%" },
    { ...KEY_AUTH, scopes: ["mcp:read"] },
  )) as DispatchFailure;
  assert.equal(refused.error, "forbidden");
});

test("with onboardingFlow off for the project, the drafts are refused and call no model", async () => {
  flagOn = false;
  for (const id of ["draft_alert", "draft_scorer"]) {
    const refused = (await m.call(id, { words: "errors pass 5%" })) as DispatchFailure;
    assert.equal(refused.error, "forbidden", id);
  }
  assert.equal(asked.length, 0);
});

test("a model call that fails keeps its reservation in the day's spend, as a widget draft does", async () => {
  current = {
    provider: "anthropic",
    model: "claude-haiku-5-5",
    async complete() {
      throw new Error("upstream 529");
    },
  };
  const failed = (await m.call("draft_scorer", {
    words: "a shop's support agent",
  })) as DispatchFailure;
  assert.equal(failed.error, "unavailable");
  const [row] = await m.db.select().from(askRequests);
  assert.equal(row?.target, "scorer");
  assert.ok((row?.usd ?? 0) > 0, `kept ${row?.usd}`);
});
