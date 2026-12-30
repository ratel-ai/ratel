import assert from "node:assert/strict";
import { test } from "node:test";
import { desc, eq, inArray } from "drizzle-orm";
import { updatePrompt } from "@/lib/catalog/agent-config/queries";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { ProjectNotice } from "@/lib/views/alerts/notices";
import { createEvalsDb, ORGANIZATION_ID } from "@/lib/views/evals/tests/support";
import { traceScorers } from "@/lib/views/scorers/schema";
import type { RoundFunds } from "../month-budget";
import { updateHarnessRun } from "../queries";
import { type HarnessRunRow, harnessDecisions, harnessRuns, harnessSettings } from "../schema";
import { HARNESS_ACTOR } from "../types";
import type { OwnAgent } from "../untested";
import { listDecisions, type WatchDeps, watchProject } from "../watch";
import { every, seedTraffic, type Traffic } from "./live-world";
import { freeFunds, seedPrompt, seedRules } from "./test-support";

const NOW = new Date("2026-11-20T12:00:00Z");
const DAY_MS = 86_400_000;
const TOPICS = ["orders", "refunds", "shipping", "returns"];
const topic = (index: number) => TOPICS[index % TOPICS.length] ?? "";
/** 95% pass, in each topic the same share. */
const HEALTHY = { days: [35, 7], tasks: 400, fails: (n) => n % 80 < 4, topic } satisfies Traffic;

async function setup({
  parts = { prompt: true, playbook: true },
  prompt = true,
  funds = freeFunds,
}: {
  parts?: { prompt: boolean; playbook: boolean };
  prompt?: boolean;
  funds?: RoundFunds;
} = {}) {
  const { db, client } = await createEvalsDb();
  // The ClickHouse of the test process keeps the traces of the earlier tests.
  const projectId = crypto.randomUUID();
  await client.exec(`insert into projects (id, organization_id, name, slug)
    values ('${projectId}', '${ORGANIZATION_ID}', 'Watched', 'watched')`);
  const rules = await seedRules(db, ["A", "B", "C"], {}, { projectId });
  await client.exec("update trace_scorers set updated_at = '2026-01-01'");
  await db.insert(harnessSettings).values({
    projectId,
    ...parts,
    monthlyLimitUsd: 25,
    onSince: new Date("2026-01-01"),
    updatedBy: "user_1",
  });
  const live = prompt ? await seedPrompt(db, projectId) : null;
  let now = NOW;
  const told: ProjectNotice[] = [];
  const ownAgent: { now: OwnAgent } = {
    now: { ok: false, missing: "sandbox", why: "sandboxes are not on" },
  };
  const deps: WatchDeps = {
    db,
    client: telemetryReadClient,
    now: () => now,
    topicNames: async () => new Map([["refunds", "Refund questions"]]),
    start: { db, enabled: async () => true, funds, queue: async () => {} },
    organizationIdOf: async () => ORGANIZATION_ID,
    tracesSharePrompt: async () => false,
    ownAgent: async () => ownAgent.now,
    tell: async (notice) => {
      told.push(notice);
    },
  };
  const world = { db, projectId, now: NOW, rules };
  return {
    db,
    projectId,
    rules,
    told,
    ownAgent,
    live,
    traffic: (...all: Traffic[]) => Promise.all(all.map((one) => seedTraffic(world, one))),
    watch: async (daysLater = 0) => {
      now = new Date(NOW.getTime() + daysLater * DAY_MS);
      return watchProject(projectId, deps);
    },
    decisions: () => listDecisions(projectId, 10, db),
    runs: (): Promise<HarnessRunRow[]> =>
      db
        .select()
        .from(harnessRuns)
        .where(eq(harnessRuns.projectId, projectId))
        .orderBy(desc(harnessRuns.createdAt)),
    /** Ends the newest round as one that proved nothing, and dates it this many days before now. */
    end: async (daysAgo: number, outcomeCode: string | null = null) => {
      const [run] = await db
        .select()
        .from(harnessRuns)
        .where(eq(harnessRuns.projectId, projectId))
        .orderBy(desc(harnessRuns.createdAt))
        .limit(1);
      if (!run.finishedAt) {
        await updateHarnessRun(run.id, { status: "completed", finishedAt: NOW, outcomeCode }, db);
      }
      await db
        .update(harnessRuns)
        .set({ createdAt: new Date(NOW.getTime() - daysAgo * DAY_MS) })
        .where(eq(harnessRuns.id, run.id));
    },
  };
}

/** The last week, with this many of 200 tasks failing in each topic. */
const lastWeek = (over: Partial<Traffic>): Traffic => ({
  days: [7, 0],
  tasks: 200,
  fails: every(20),
  topic,
  ...over,
});
const ACROSS = lastWeek({ fails: (n) => n % 20 < 8 });
const IN_REFUNDS = lastWeek({ fails: (n) => topic(n) === "refunds" && n % 20 < 18 });

test("a real drop across the topics starts one round of the prompt, once a day, and says why", async () => {
  const t = await setup();
  await t.traffic(HEALTHY, ACROSS);
  const decision = await t.watch();
  assert.equal(decision?.outcome, "started", decision?.reason);
  assert.equal(decision?.part, "prompt");
  assert.match(
    decision?.reason ?? "",
    /"[ABC]" fell from 95% to 60%, and 2 more rules fell\. The failures are in many topics, .* started a round of the prompt/,
  );
  const [rule] = decision?.numbers.rules ?? [];
  assert.deepEqual([rule?.fell, rule?.recent.runs, rule?.normal.runs], [true, 200, 400]);
  const [run, ...more] = await t.runs();
  assert.equal(more.length, 0);
  assert.deepEqual(
    [run?.id, run?.part, run?.startedBy, run?.promptId],
    [decision?.runId, "prompt", HARNESS_ACTOR, t.live?.id],
  );
  assert.equal(await t.watch(), null, "one decision a day");
  assert.equal((await t.decisions()).length, 1);
  assert.deepEqual(
    t.told.map(({ title }) => title),
    ["Quality fell, and Ratel trains the prompt"],
  );
});

test("a drop in one topic starts a round of the playbook, with the name of the topic", async () => {
  const t = await setup();
  await t.traffic(HEALTHY, IN_REFUNDS);
  const decision = await t.watch();
  assert.deepEqual([decision?.outcome, decision?.part], ["started", "playbook"], decision?.reason);
  assert.match(decision?.reason ?? "", /in the topic "Refund questions"/);
  assert.equal(decision?.numbers.place?.key, "refunds");
});

test("a drop inside chance, and a healthy week, start nothing", async () => {
  for (const fails of [every(20), (n: number) => n % 50 < 4]) {
    const t = await setup();
    await t.traffic(HEALTHY, lastWeek({ fails }));
    const decision = await t.watch();
    assert.deepEqual([decision?.outcome, decision?.code], ["normal", "normal"], decision?.reason);
    assert.equal((await t.runs()).length, 0);
    assert.deepEqual(t.told, []);
  }
  const quiet = await setup();
  await quiet.traffic(HEALTHY, { ...ACROSS, tasks: 20 });
  assert.equal((await quiet.watch())?.code, "too_few_tasks");
});

test("a rule under 80% that chance can explain starts nothing, and the reason does not call it normal", async () => {
  const t = await setup();
  await t.traffic(lastWeek({ tasks: 60, fails: every(4) }));
  const decision = await t.watch();
  assert.equal(decision?.code, "normal", decision?.reason);
  assert.match(
    decision?.reason ?? "",
    /passes 75%.*Ratel wants 80%, but so few tasks do not prove/,
  );
  assert.doesNotMatch(decision?.reason ?? "", /No rule is below|is normal/);
});

test("scores of two readings of a judge are never compared: Ratel sees no drop, and says why it waits", async () => {
  const t = await setup();
  const since = new Date(NOW.getTime() - 3 * DAY_MS).toISOString();
  const config = { prompt: "?", output: "boolean", reads: "tool_calls", readsSince: since };
  // The time of the change of the rule is old here, so only the reading keeps the scores apart.
  await t.db
    .update(traceScorers)
    .set({ kind: "judge", config, updatedAt: new Date(NOW.getTime() - 60 * DAY_MS) } as never)
    .where(inArray(traceScorers.id, t.rules));
  await t.traffic(
    { ...HEALTHY, judgeReads: "reply" },
    { ...ACROSS, days: [7, 3], judgeReads: "reply" },
    lastWeek({ days: [3, 0], tasks: 60, fails: every(6), judgeReads: "tool_calls" }),
  );
  const decision = await t.watch();
  assert.deepEqual([decision?.outcome, decision?.code], ["normal", "normal"], decision?.reason);
  assert.equal(
    decision?.reason,
    `No rule is below 80%. Ratel has no earlier level to compare with yet. The judge also reads the tool calls since ${since.slice(0, 10)}, so earlier scores do not count.`,
  );
  assert.deepEqual(
    decision?.numbers.rules.map(({ recent, normal }) => [recent.runs, normal.runs]),
    t.rules.map(() => [60, 0]),
  );
  assert.equal((await t.runs()).length, 0);
});

test("many failures in one topic since the last round start a round with no drop", async () => {
  const t = await setup();
  const weak = (n: number) => topic(n) === "refunds" && n % 12 === 1;
  await t.traffic({ ...HEALTHY, fails: weak }, lastWeek({ fails: weak }));
  const decision = await t.watch();
  assert.deepEqual([decision?.outcome, decision?.part], ["started", "playbook"], decision?.reason);
  assert.match(decision?.reason ?? "", /51 failures are in the topic "Refund questions"/);
});

test("tool errors that rose, and a changed model, block the round and say what to look at", async () => {
  for (const [over, code, words] of [
    [{ toolFails: every(3) }, "tool_errors", /Tool errors rose .* to 34%.*did not start/],
    [{ model: () => "model-b" }, "model_changed", /now runs more on model-b/],
    [{ tool: () => "new_lookup" }, "tools_changed", /new: new_lookup/],
  ] as const) {
    const t = await setup();
    await t.traffic(HEALTHY, { ...ACROSS, ...over });
    const decision = await t.watch();
    assert.deepEqual([decision?.outcome, decision?.code], ["blocked", code], decision?.reason);
    assert.match(decision?.reason ?? "", words);
    assert.equal((await t.runs()).length, 0);
    assert.equal(t.told.length, 1);
    await t.watch(1);
    assert.equal(t.told.length, 1, "the same answer is told once");
  }
});

test("the other part never takes the place of the one that the cause points at", async () => {
  const off = await setup({ parts: { prompt: false, playbook: true } });
  await off.traffic(HEALTHY, ACROSS);
  const decision = await off.watch();
  assert.deepEqual([decision?.code, decision?.part], ["part_off", "prompt"]);
  assert.match(decision?.reason ?? "", /The prompt is off\. Turn it on/);
  const none = await setup({ prompt: false });
  await none.traffic(HEALTHY, ACROSS);
  assert.equal((await none.watch())?.code, "no_prompt");
  for (const t of [off, none]) assert.equal((await t.runs()).length, 0);
});

test("one open round, one round a week for a part, and a stop after two rounds with no gain until something changes", async () => {
  const t = await setup();
  await t.traffic(HEALTHY, ACROSS);
  await t.watch(-0.5);
  assert.equal((await t.watch(1))?.code, "open_round");
  await t.end(3);
  assert.equal((await t.watch(2))?.code, "round_this_week");
  await t.end(5);
  const second = await t.watch(3);
  assert.equal(second?.outcome, "started", second?.reason);
  await t.end(4.5);
  const stopped = await t.watch(4);
  assert.equal(stopped?.code, "no_gain_twice", stopped?.reason);
  assert.equal((await t.runs()).length, 2);
  assert.match(t.told.at(-1)?.text ?? "", /found no gain, so Ratel stopped/);
  await updatePrompt(t.projectId, t.live?.id ?? "", undefined, { text: "New text." }, t.db);
  assert.equal(await t.watch(4.3), null, "the same day");
  assert.equal((await t.watch(5))?.outcome, "started", "the prompt changed");
});

test("a round that could not test starts no other one for the same failures until a person acts", async () => {
  const world = async () => {
    const t = await setup();
    await t.traffic(HEALTHY, IN_REFUNDS);
    await t.watch(-0.5);
    await t.end(9, "untested");
    const waits = await t.watch(1);
    assert.equal(waits?.code, "untested", waits?.reason);
    assert.match(waits?.reason ?? "", /could not test it\. Look at it first/);
    return t;
  };
  const sandbox = await world();
  sandbox.ownAgent.now = { ok: true, evalId: "e" };
  assert.equal((await sandbox.watch(2))?.outcome, "started", "the own agent can test now");

  const rewritten = await world();
  await updatePrompt(
    rewritten.projectId,
    rewritten.live?.id ?? "",
    undefined,
    { text: "New." },
    rewritten.db,
  );
  assert.equal((await rewritten.watch(2))?.outcome, "started", "the prompt changed");

  // Two of them are not two rounds with no gain: a person started a round, and it found nothing.
  const byHand = await world();
  const [first] = await byHand.runs();
  assert.ok(first);
  const { id: _, createdAt: __, ...copy } = first;
  await byHand.db.insert(harnessRuns).values({
    ...copy,
    startedBy: "user_1",
    outcomeCode: "no_candidate",
    createdAt: new Date(NOW.getTime() - 8 * DAY_MS),
  });
  assert.equal((await byHand.watch(2))?.outcome, "started");
});

test("a round that could not test does not stop a round for another topic", async () => {
  const t = await setup();
  await t.traffic(HEALTHY, IN_REFUNDS);
  await t.watch(-0.5);
  await t.end(9, "untested");
  const [decision] = await t.decisions();
  assert.ok(decision?.numbers.place);
  const place = { ...decision.numbers.place, key: "orders" };
  await t.db
    .update(harnessDecisions)
    .set({ numbers: { ...decision.numbers, place } })
    .where(eq(harnessDecisions.id, decision.id));
  assert.equal((await t.watch(1))?.outcome, "started");
});

test("a round that does not fit in the month, or whose cost is not known, does not start", async () => {
  for (const [answerUsd, code] of [
    [1, "over_month"],
    [null, "unknown_cost"],
  ] as const) {
    const prices = async () => ({ answerUsd, judgeUsdPerToken: 0, rules: 3 });
    const t = await setup({ funds: { ...freeFunds, prices } });
    await t.traffic(HEALTHY, ACROSS);
    const decision = await t.watch();
    assert.deepEqual([decision?.outcome, decision?.code], ["waited", code]);
    assert.equal((await t.runs()).length, 0);
  }
});

test("with both parts off nothing is looked at", async () => {
  const t = await setup();
  await t.db.update(harnessSettings).set({ prompt: false, playbook: false, onSince: null });
  await t.traffic(HEALTHY, ACROSS);
  assert.equal(await t.watch(), null);
  assert.deepEqual(await t.decisions(), []);
  assert.equal((await t.runs()).length, 0);
});
