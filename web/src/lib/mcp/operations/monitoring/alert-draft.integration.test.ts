import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { TextModel } from "@/lib/contracts/models";
import type { McpErrorBody as DispatchFailure } from "@/lib/mcp/errors";
import { assembleOperations } from "@/lib/mcp/operations";
import { fakeTextModel } from "@/lib/readings/models/fake";
import { resetAlertDraftLimits } from "@/lib/views/alerts/draft-actions";
import * as store from "@/lib/views/alerts/store";
import { alertDraftOperations } from "./alert-draft";
import { KEY_AUTH, type Monitoring, monitoring, PROJECT } from "./test-support";

const SLOW = {
  name: "Runs get slow",
  measure: "latency",
  aggregation: "p95",
  operator: "above",
  threshold: 8000,
  windowMinutes: 15,
};

let m: Monitoring;
let current: TextModel | null;
let asked: { system: string; user: string }[];

beforeEach(async () => {
  resetAlertDraftLimits();
  asked = [];
  current = fakeTextModel({
    reply: (request) => {
      asked.push({ system: request.system, user: request.user });
      return JSON.stringify(SLOW);
    },
  });
  m = await monitoring(() => alertDraftOperations(() => ({ model: current })));
});

test("draft_alert turns words into a whole alert on a metric, and saves nothing", async () => {
  const data = await m.data<{
    draft: {
      name: string;
      operator: string;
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
  assert.deepEqual(await store.listAlertRules(PROJECT, m.db as never), []);
});

test("draft_alert says so in words when the model's answer is no alert, and names no query", async () => {
  current = fakeTextModel({ reply: () => JSON.stringify({ ...SLOW, measure: "nothing" }) });
  const failed = (await m.call("draft_alert", { words: "something odd" })) as DispatchFailure;
  assert.equal(failed.ok, false);
  assert.match(failed.message, /Say it in other words/);
  assert.doesNotMatch(failed.message, /rql|select|sql/i);
});

test("draft_alert without a model says the deployment has none", async () => {
  current = null;
  const failed = (await m.call("draft_alert", { words: "errors pass 5%" })) as DispatchFailure;
  assert.equal(failed.ok, false);
  assert.equal(failed.error, "unavailable");
  assert.match(failed.message, /model/);
});

test("draft_alert calls a model, so it needs mcp:write, and one person has a limit per minute", async () => {
  const [operation] = alertDraftOperations().filter(({ id }) => id === "draft_alert");
  assert.equal(operation?.mutates, true);
  assert.ok(!assembleOperations({ includeWrites: false }).some(({ id }) => id === "draft_alert"));
  assert.ok(assembleOperations({}).some(({ id }) => id === "draft_alert"));

  for (let index = 0; index < 10; index += 1)
    await m.data("draft_alert", { words: `errors pass ${index}%` });
  const limited = (await m.call("draft_alert", { words: "one more" })) as DispatchFailure;
  assert.equal(limited.ok, false);
  assert.equal(limited.error, "rate_limited");
  assert.equal(asked.length, 10);

  if (KEY_AUTH.kind !== "api-key") return;
  const refused = (await m.call(
    "draft_alert",
    { words: "errors pass 5%" },
    { ...KEY_AUTH, scopes: ["mcp:read"] },
  )) as DispatchFailure;
  assert.equal(refused.error, "forbidden");
});
