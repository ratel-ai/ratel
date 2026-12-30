import assert from "node:assert/strict";
import { test } from "node:test";
import { eq, sql } from "drizzle-orm";
import { ossHarnessTraining } from "@/lib/adapters/oss/harness-training";
import { updatePrompt } from "@/lib/catalog/agent-config/queries";
import type { HarnessTrainingPort } from "@/lib/contracts/harness-training";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { createEvalsDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { TASK_SCORERS_ACTOR } from "@/lib/views/scorers/config";
import { createScorer } from "@/lib/views/scorers/store";
import { judgeDraft } from "@/lib/views/scorers/test-support";
import { startMeasurement } from "../measure";
import { checkFunds, monthBudget, type RoundFunds } from "../month-budget";
import { markReported, unreportedRuns } from "../queries";
import { approvedRules } from "../rules";
import { harnessLiveSpend, harnessRuns } from "../schema";
import { changeSettings, loadSettings, type SettingsDeps } from "../settings";
import { startHarnessRun } from "../start";
import { every, seedTraffic } from "./live-world";
import { freeFunds, seedPrompt, seedRules } from "./test-support";

const SUBJECT = { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID };
const NOW = new Date("2026-11-20T12:00:00Z");

async function setup() {
  const { db } = await createEvalsDb();
  let shares = false;
  const deps: SettingsDeps = {
    db,
    client: telemetryReadClient,
    enabled: async () => true,
    now: () => NOW,
    tracesSharePrompt: async () => shares,
  };
  const change = (over: Parameters<typeof changeSettings>[0]["change"]) =>
    changeSettings({ projectId: PROJECT_ID, actor: "user_1", change: over }, deps);
  const start = (funds: RoundFunds) =>
    startHarnessRun(
      { subject: SUBJECT, part: "playbook", startedBy: "user_1" },
      { db, enabled: async () => true, funds, queue: async () => {} },
    );
  const spendLive = (day: string, usd: number) =>
    db.insert(harnessLiveSpend).values({ projectId: PROJECT_ID, day, usd });
  const end = (runId: string, spendUsd: number) =>
    db
      .update(harnessRuns)
      .set({ status: "completed", spendUsd, lastSpendAt: NOW, finishedAt: NOW })
      .where(eq(harnessRuns.id, runId));
  return {
    db,
    end,
    deps,
    change,
    start,
    spendLive,
    sharePrompt: () => {
      shares = true;
    },
  };
}

const codeOf = (result: { ok: boolean; code?: string }) => (result.ok ? "ok" : result.code);

test("both parts are off by default, and one goes on only with 3 approved eval rules", async () => {
  const t = await setup();
  const first = await loadSettings(PROJECT_ID, t.deps);
  assert.deepEqual(first.parts, { prompt: false, playbook: false });
  assert.deepEqual([first.monthlyLimitUsd, first.onSince], [25, null]);
  assert.match(first.blocked.playbook ?? "", /needs 3 approved eval rules.*has none/);
  assert.match(first.rulesHref, /scorers/);

  await seedRules(t.db, ["One", "Two"]);
  assert.equal(codeOf(await t.change({ playbook: true })), "too_few_rules");
  await seedRules(t.db, ["Three"]);
  assert.equal(codeOf(await t.change({ playbook: true })), "ok");
  const on = await loadSettings(PROJECT_ID, t.deps);
  assert.deepEqual([on.parts, on.onSince], [{ prompt: false, playbook: true }, NOW]);
  assert.equal(codeOf(await t.change({ playbook: false })), "ok");
  assert.equal((await loadSettings(PROJECT_ID, t.deps)).onSince, null);
});

test("a rule that is off, made by the system or of some tasks only is not approved", async () => {
  const t = await setup();
  await seedRules(t.db, ["Off"], { enabled: false });
  await seedRules(t.db, ["Some tasks"], { tasks: ["task-a"] });
  await seedRules(t.db, ["System"], {}, { actor: TASK_SCORERS_ACTOR });
  await seedRules(t.db, ["Mine"]);
  const rules = await approvedRules(PROJECT_ID, t.db);
  assert.deepEqual(
    rules.map(({ scorer }) => scorer.name),
    ["Mine"],
  );
});

test("a project with no prompt can turn on only the playbook", async () => {
  const t = await setup();
  await seedRules(t.db);
  assert.equal(codeOf(await t.change({ prompt: true })), "no_prompt");
  assert.equal(codeOf(await t.change({ playbook: true })), "ok");
  t.sharePrompt();
  assert.equal(codeOf(await t.change({ prompt: true })), "ok");

  const catalog = await setup();
  await seedRules(catalog.db);
  await seedPrompt(catalog.db);
  assert.equal(codeOf(await catalog.change({ prompt: true })), "ok");
});

test("the limit is an amount, and it changes with both parts off", async () => {
  const t = await setup();
  for (const bad of [-1, Number.NaN, 1e9]) {
    assert.equal(codeOf(await t.change({ monthlyLimitUsd: bad })), "bad_limit");
  }
  assert.equal(codeOf(await t.change({ monthlyLimitUsd: 0 })), "ok");
  assert.equal((await loadSettings(PROJECT_ID, t.deps)).monthlyLimitUsd, 0);
});

test("scoring and training of the calendar month count together, and a round whose worst case does not fit does not start", async () => {
  const t = await setup();
  // 180 answers of 0.05 USD and 5 USD of training calls: 14 USD.
  const funds: RoundFunds = {
    training: ossHarnessTraining,
    prices: async () => ({ answerUsd: 0.05, judgeUsdPerToken: 0, rules: 3 }),
    now: () => NOW,
  };
  await t.spendLive("2026-10-31", 100);
  await t.spendLive("2026-11-02", 4);
  const first = await t.start(funds);
  assert.ok(first.ok, "14 of 21 USD");
  await t.end(first.run.id, 8);
  assert.deepEqual(await monthBudget(PROJECT_ID, NOW, t.db), {
    limitUsd: 25,
    scoringUsd: 4,
    trainingUsd: 8,
    leftUsd: 13,
  });
  const second = await t.start(funds);
  assert.ok(!second.ok);
  assert.equal(second.code, "over_month");
  assert.match(second.message, /up to \$14.*only \$13.*limit of \$25.*Raise the limit/);
  assert.equal((await t.db.select().from(harnessRuns)).length, 1);
  await t.change({ monthlyLimitUsd: 27 });
  assert.ok((await t.start(funds)).ok, "a higher limit has room");
});

test("the open-source edition allows each round and charges nothing; one that refuses stops a round and a measurement", async () => {
  const t = await setup();
  assert.deepEqual(await ossHarnessTraining.mayTrain(SUBJECT, { part: null, maxCostUsd: null }), {
    ok: true,
  });
  await ossHarnessTraining.recordRound(SUBJECT, { reference: "r", kind: "training", costUsd: 1 });

  const asked: unknown[] = [];
  const training: Pick<HarnessTrainingPort, "mayTrain"> = {
    mayTrain: async (subject, round) => {
      asked.push([subject, round]);
      return { ok: false, message: "The plan has no training." };
    },
  };
  const funds = { ...freeFunds, training };
  const refused = await t.start(funds);
  assert.ok(!refused.ok);
  assert.deepEqual([refused.code, refused.message], ["not_allowed", "The plan has no training."]);
  assert.deepEqual(asked, [[SUBJECT, { part: "playbook", maxCostUsd: 5 }]]);
  const measured = await startMeasurement(
    { subject: SUBJECT, startedBy: "user_1" },
    { db: t.db, enabled: async () => true, funds, queue: async () => {} },
  );
  assert.equal(measured.ok, false);
  assert.equal((await t.db.select().from(harnessRuns)).length, 0);
});

test("an unknown cost of an answer does not hide the known part", async () => {
  const t = await setup();
  const funds: RoundFunds = {
    ...freeFunds,
    prices: async () => ({ answerUsd: null, judgeUsdPerToken: 0, rules: 1 }),
  };
  const known = await checkFunds(SUBJECT, "prompt", t.db, funds);
  assert.deepEqual(known, { ok: true, worstUsd: 5, known: false });
  await t.change({ monthlyLimitUsd: 4 });
  assert.equal(codeOf(await checkFunds(SUBJECT, "prompt", t.db, funds)), "over_month");
});

test("an ended run is reported once with its cost", async () => {
  const t = await setup();
  const started = await t.start(freeFunds);
  assert.ok(started.ok);
  assert.deepEqual(await unreportedRuns(10, t.db), []);
  await t.end(started.run.id, 1.5);
  const [row, ...others] = await unreportedRuns(10, t.db);
  assert.equal(others.length, 0);
  assert.deepEqual([row?.id, row?.kind, row?.costUsd], [started.run.id, "training", 1.5]);
  await markReported(started.run.id, NOW, t.db);
  assert.deepEqual(await unreportedRuns(10, t.db), []);
});

test("a part that is turned on makes its old rules read the tool calls, and says which ones before", async () => {
  const t = await setup();
  const [old] = await Promise.all(
    ["Polite", "Honest"].map((name) =>
      createScorer(PROJECT_ID, judgeDraft({ name }), "user_1", t.db),
    ),
  );
  await seedRules(t.db, ["Fast"]);
  await t.db.execute(
    sql`update trace_scorers set config = config - 'reads', updated_at = now() - interval '9 days' where id = ${old}`,
  );
  assert.deepEqual((await loadSettings(PROJECT_ID, t.deps)).replyOnly, ["Polite"]);
  await t.change({ monthlyLimitUsd: 5 });
  assert.deepEqual(
    (await loadSettings(PROJECT_ID, t.deps)).replyOnly,
    ["Polite"],
    "only the limit",
  );
  const others = async () =>
    (await approvedRules(PROJECT_ID, t.db)).filter(({ scorer }) => scorer.id !== old);
  const before = await others();
  assert.equal(codeOf(await t.change({ playbook: true })), "ok");
  assert.deepEqual((await loadSettings(PROJECT_ID, t.deps)).replyOnly, []);
  assert.deepEqual(await others(), before, "the other rules keep their scores");
});

test("a rule under 80% is named with its rate and its link, and the part can still go on", async () => {
  const t = await setup();
  const [strict, good, fresh] = await seedRules(t.db, ["Strict", "Good", "Fresh"]);
  assert.ok(strict && good && fresh);
  await t.db.execute(sql`update trace_scorers set updated_at = ${"2026-10-01"}`);
  const seed = (rules: string[], tasks: number, n: number) =>
    seedTraffic(
      { db: t.db, projectId: PROJECT_ID, now: NOW, rules },
      { days: [20, 0], tasks, fails: every(n) },
    );
  await seed([strict], 60, 2);
  await seed([good], 60, 5);
  await seed([fresh], 39, 1);
  const { ruleWarning } = await loadSettings(PROJECT_ID, t.deps);
  assert.equal(ruleWarning.low?.title, "1 rule passes less than 80% of the live tasks");
  assert.match(ruleWarning.low?.why ?? "", /weak there, or the rule can be too strict/);
  assert.deepEqual(
    ruleWarning.low?.rules.map(({ name, scored, passRate, href }) => [
      name,
      scored,
      passRate,
      href,
    ]),
    [["Strict", 60, 0.5, `/project/${PROJECT_ID}/scorers/${strict}`]],
  );
  assert.match(ruleWarning.unknown ?? "", /not known yet for “Fresh”\./);
  assert.equal(codeOf(await t.change({ playbook: true })), "ok");
  assert.deepEqual((await loadSettings(PROJECT_ID, t.deps)).ruleWarning, ruleWarning);

  // The scores of a rule before its change are of another question.
  await t.db.execute(
    sql`update trace_scorers set updated_at = ${"2026-11-19"} where id = ${strict}`,
  );
  const changed = (await loadSettings(PROJECT_ID, t.deps)).ruleWarning;
  assert.equal(changed.low, null);
  assert.match(changed.unknown ?? "", /“Strict”, “Fresh”/);
});

test("the rates count from the last change of the live prompt, and a prompt that is only added changes nothing", async () => {
  const t = await setup();
  const rules = await seedRules(t.db, ["One", "Two", "Three"]);
  await t.db.execute(sql`update trace_scorers set updated_at = ${"2026-10-01"}`);
  await seedTraffic(
    { db: t.db, projectId: PROJECT_ID, now: NOW, rules },
    { days: [20, 10], tasks: 60, fails: every(2) },
  );
  const low = async () =>
    (await loadSettings(PROJECT_ID, t.deps)).ruleWarning.low?.rules.map(({ scored }) => scored);
  const prompt = await seedPrompt(t.db);
  assert.deepEqual(await low(), [60, 60, 60]);

  const edited = await updatePrompt(
    PROJECT_ID,
    prompt.id,
    prompt.version,
    { text: "Another text." },
    t.db,
  );
  assert.ok(edited.ok);
  await t.db.execute(
    sql`update prompt_versions set published_at = ${"2026-11-08"} where version = ${edited.row.version}`,
  );
  assert.equal(await low(), undefined, "too few tasks since the edit");
});
