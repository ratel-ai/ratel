import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { getPrompt } from "@/lib/catalog/agent-config/queries";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { ProjectNotice } from "@/lib/views/alerts/notices";
import { createEvalsDb, ORGANIZATION_ID } from "@/lib/views/evals/tests/support";
import { liveTextsOf } from "../live-texts";
import { loadHarnessRunPage } from "../page-load";
import { candidatesOf } from "../queries";
import { createHarnessRegistration } from "../register";
import { advanceHarnessRun } from "../run";
import { type HarnessRunRow, harnessDecisions, harnessRuns, harnessSettings } from "../schema";
import { loadSelfHealing } from "../self-healing";
import { livePlaybook, shipHarnessCandidate } from "../ship";
import { lookAtLiveTexts, projectsToLookAt } from "../sight";
import { readLiveScores } from "../track";
import { type CandidateKind, HARNESS_ACTOR } from "../types";
import { tellRoundEnd, type WatchDeps, watchProject } from "../watch";
import { takeBack } from "../way-back";
import { every, seedTraffic, type Traffic } from "./live-world";
import { roundDeps } from "./round-world";
import { BASE_TEXT, freeFunds, seedPrompt, seedRules, unseen } from "./test-support";

/**
 * The whole loop, with fake models (ADR-0039, decision 20): quality drops, the cause picks the part, one
 * round starts by itself, a person approves, live quality is compared, and a worse result gives a
 * warning with a way back.
 */

const DAY_MS = 86_400_000;
const NOW = Date.now();
const TOPICS = ["orders", "refunds", "shipping", "returns"];
const topic = (index: number) => TOPICS[index % TOPICS.length] ?? "";

async function world(parts: Record<CandidateKind, boolean>) {
  const { db, client } = await createEvalsDb();
  const projectId = crypto.randomUUID();
  await client.exec(`insert into projects (id, organization_id, name, slug)
    values ('${projectId}', '${ORGANIZATION_ID}', 'Shop', 'shop')`);
  const rules = await seedRules(db, ["A", "B", "C"], {}, { projectId });
  await client.exec("update trace_scorers set updated_at = '2026-01-01'");
  const isOn = parts.prompt || parts.playbook;
  await db.insert(harnessSettings).values({
    projectId,
    ...parts,
    monthlyLimitUsd: 25,
    onSince: isOn ? new Date("2026-01-01") : null,
    updatedBy: "user_1",
  });
  const prompt = await seedPrompt(db, projectId);
  let days = 0;
  const now = () => new Date(NOW + days * DAY_MS);
  const told: ProjectNotice[] = [];
  const tell = async (notice: ProjectNotice) => {
    if (!told.some(({ key }) => key === notice.key)) told.push(notice);
  };
  const queued: string[] = [];
  const queue = async (_projectId: string, runId: string) => {
    queued.push(runId);
    return { queued: true };
  };
  const person = { db, enabled: async () => true, now };
  const watchDeps: WatchDeps = {
    db,
    client: telemetryReadClient,
    now,
    topicNames: async () => new Map([["refunds", "Refund questions"]]),
    start: { ...person, funds: freeFunds, queue },
    organizationIdOf: async () => ORGANIZATION_ID,
    tracesSharePrompt: async () => false,
    ownAgent: async () => ({ ok: false, missing: "sandbox", why: "sandboxes are not on" }),
    tell,
  };
  const next = { breaks: false, hasModel: true, text: `${BASE_TEXT} Read the rules first.` };
  const roundParts = { ...roundDeps(db, next, unseen()), now };
  const registration = createHarnessRegistration({
    offForAll: () => false,
    enabled: async () => true,
    listOpen: async () => [],
    queue,
    advance: async () => ({}),
    listOn: async () => (isOn ? [projectId] : []),
    scoreLive: async () => assert.fail("the traffic of the test has its scores"),
    watch: (id) => watchProject(id, watchDeps),
    listToLookAt: () => projectsToLookAt(now(), 10, db),
    lookAt: async (id) =>
      lookAtLiveTexts(id, {
        db,
        now,
        tell,
        readContent: async () => false,
        systems: async () => new Map(),
        scores: async (project, plan) =>
          readLiveScores(project, plan, { db, client: await telemetryReadClient() }),
      }),
    listUnreported: async () => [],
    report: async () => {},
    markReported: async () => {},
  });
  const runs = (): Promise<HarnessRunRow[]> =>
    db.select().from(harnessRuns).where(eq(harnessRuns.projectId, projectId));
  return {
    db,
    projectId,
    prompt,
    told,
    person,
    runs,
    decisions: () =>
      db.select().from(harnessDecisions).where(eq(harnessDecisions.projectId, projectId)),
    traffic: (one: Traffic) =>
      seedTraffic({ db, projectId, now: new Date(NOW), rules }, { topic, ...one }),
    /** One tick of the drain this many days later, with the jobs that it queued. */
    tick: async (later: number) => {
      days = later;
      for (const step of registration.drainSteps ?? []) {
        if (step.name === "harness_live_scores") continue;
        await step.run();
      }
      for (const runId of queued.splice(0)) {
        for (let job = 0; job < 5; job += 1) await advanceHarnessRun(projectId, runId, roundParts);
        await tellRoundEnd(projectId, runId, { db, tell });
      }
    },
    /** What the page shows. */
    healing: () =>
      loadSelfHealing(projectId, { ...watchDeps, tracesSharePrompt: async () => false }),
    /** What the live agent reads from Ratel. */
    served: async () => ({
      prompt: (await getPrompt(projectId, prompt.id, db))?.text,
      playbook: (await livePlaybook(projectId, db, () => false))?.playbook.text ?? null,
    }),
  };
}

const HEALTHY: Traffic = { days: [35, 7], tasks: 400, fails: (n) => n % 80 < 4 };
const DROPS: Record<CandidateKind, Traffic> = {
  prompt: { days: [7, 0], tasks: 200, fails: (n) => n % 20 < 8 },
  playbook: { days: [7, 0], tasks: 200, fails: (n) => topic(n) === "refunds" && n % 20 < 18 },
};

for (const part of ["playbook", "prompt"] as const) {
  test(`the whole loop of the ${part}: drop, cause, one round, a person, worse, and back`, async () => {
    const t = await world({ prompt: true, playbook: true });
    const old = await t.served();
    const { version } = t.prompt;
    await t.traffic({ ...HEALTHY, promptVersion: version });
    await t.traffic({ ...DROPS[part], promptVersion: version });
    await t.tick(0);
    const [run, ...more] = await t.runs();
    assert.equal(more.length, 0);
    assert.deepEqual(
      [run?.part, run?.startedBy, run?.status],
      [part, HARNESS_ACTOR, "completed"],
      run?.outcomeMessage ?? "",
    );
    assert.deepEqual(
      t.told.map(({ title }) => title),
      [`Quality fell, and Ratel trains the ${part}`, `A better ${part} waits for you`],
    );
    assert.deepEqual(await t.served(), old, "nothing goes live without a person");
    const offered = await t.healing();
    assert.equal(offered.status[part].text, "A tested version waits for you.");
    assert.match(offered.history[0]?.text ?? "", /The new version passes .* It waits for you\./);
    assert.deepEqual(offered.chart?.marks, []);
    const points = offered.chart?.points ?? [];
    assert.ok(points.length > 20, "a point for each day with enough scored tasks");
    assert.ok((points[0]?.rate ?? 0) > (points.at(-1)?.rate ?? 1), "the drop is in the chart");

    await t.tick(1);
    assert.equal((await t.decisions()).at(-1)?.code, "result_waits");
    assert.equal((await t.runs()).length, 1, "no round before the person decides");

    assert.ok(run);
    const [candidate] = await candidatesOf(run.id, t.db);
    assert.ok(candidate);
    const input = { projectId: t.projectId, candidateId: candidate.id, actor: "user_1" };
    const shipped = await shipHarnessCandidate(input, t.person);
    assert.ok(shipped.ok, JSON.stringify(shipped));
    const now = await t.served();
    assert.notDeepEqual(now, old);
    assert.equal(
      (await t.healing()).status[part].text,
      `The new ${part} is live. Ratel compares the quality before and after it.`,
      "the drop of before is not the news any more",
    );

    // The new text makes the live agent worse.
    await t.traffic({
      days: [-1, -4],
      tasks: 120,
      fails: (n) => !every(4)(n),
      promptVersion: part === "prompt" ? version + 1 : version,
    });
    await t.tick(4);
    const [live] = await liveTextsOf([candidate.id], t.db);
    assert.equal(live?.verdict, "worse", JSON.stringify(live));
    assert.equal(t.told.at(-1)?.title, `Live quality is worse with the new ${part}`);
    assert.match(t.told.at(-1)?.text ?? "", /25% of the tasks pass.*version before back/);
    assert.deepEqual(await t.served(), now, "nothing goes back without a person");
    assert.equal((await t.decisions()).at(-1)?.code, "worse_live");

    const worse = await t.healing();
    assert.equal(worse.status[part].text, `Live quality is worse with the new ${part}.`);
    assert.equal(worse.chart?.marks.length, 1);
    assert.match(
      worse.history.find(({ tone }) => tone === "danger")?.text ?? "",
      /went live\. Live quality is worse: \d+% of the tasks passed before, and 25% after\./,
    );

    // "On live traffic" has the numbers of the history, also when a new count gives other ones.
    const page = await loadHarnessRunPage(t.projectId, run.id, t.db, {
      db: t.db,
      now: t.person.now,
      scores: async () => assert.fail("the kept comparison is the one source"),
    });
    assert.match(page?.live?.message ?? "", /^Worse on live traffic/);
    const rates = page?.live?.rows.find(({ id }) => id === "measured");
    assert.deepEqual(
      [rates?.before.rate, rates?.after.rate],
      [live?.sides?.before.passRate, live?.sides?.after.passRate],
    );
    assert.equal(rates?.after.rate, 0.25);
    assert.equal(page?.live?.rows.filter(({ name }) => name.startsWith("Scorer:")).length, 3);

    assert.ok((await takeBack(input, t.person)).ok);
    assert.match((await t.healing()).history[0]?.text ?? "", /A person took the new .* back/);
    assert.deepEqual(await t.served(), old);
    assert.equal((await t.runs()).length, 1);
  });
}

test("a project that healed has no warning from the scores before the new version, and the status agrees with a rule that is low now", async () => {
  const t = await world({ prompt: true, playbook: true });
  const { version } = t.prompt;
  await t.traffic({ ...HEALTHY, promptVersion: version });
  await t.traffic({ ...DROPS.prompt, tasks: 400, promptVersion: version });
  await t.tick(0);
  const before = await t.healing();
  assert.equal(
    before.settings.ruleWarning.low?.rules.length,
    3,
    "the bad week counts until a change",
  );
  const [run] = await t.runs();
  assert.ok(run);
  const [candidate] = await candidatesOf(run.id, t.db);
  assert.ok(candidate);
  await t.tick(1);
  const input = { projectId: t.projectId, candidateId: candidate.id, actor: "user_1" };
  assert.ok((await shipHarnessCandidate(input, t.person)).ok);
  assert.equal(
    (await t.healing()).settings.ruleWarning.low,
    null,
    "no score of the new version yet",
  );

  const live = { days: [-1.05, -9], promptVersion: version + 1 } as const;
  await t.traffic({ ...live, tasks: 120, fails: (n) => n % 40 === 0 });
  await t.tick(9);
  const healed = await t.healing();
  assert.equal(healed.settings.ruleWarning.low, null);
  assert.equal(healed.settings.ruleWarning.unknown, null);
  assert.equal((await t.decisions()).at(-1)?.code, "normal");
  assert.equal(healed.status.prompt.text, "Quality is normal. Nothing to do.");

  // The same day, with failures that are too few to be sure of: the rate is low, and no round starts.
  await t.traffic({ ...live, days: [-2, -9], tasks: 120, fails: every(2) });
  const low = await t.healing();
  assert.equal(low.settings.ruleWarning.low?.rules.length, 3);
  assert.match(
    low.settings.ruleWarning.low?.why ?? "",
    /Only the tasks since \d{4}-\d\d-\d\d count/,
  );
  assert.equal(low.status.prompt.text, "Quality did not fall, but 3 rules are low.");
});

test("with both parts off, no round starts and nothing is decided or told", async () => {
  const t = await world({ prompt: false, playbook: false });
  await t.traffic(HEALTHY);
  await t.traffic(DROPS.prompt);
  await t.tick(0);
  assert.deepEqual([await t.runs(), await t.decisions(), t.told], [[], [], []]);
});
