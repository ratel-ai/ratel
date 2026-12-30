import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { createElement } from "react";
import { HarnessChoices } from "@/components/console/harness/HarnessChoices";
import { HarnessRuns } from "@/components/console/harness/HarnessRuns";
import { HarnessRunView } from "@/components/console/harness/HarnessRunView";
import { MeasureCost } from "@/components/console/harness/MeasureSharesDialog";
import { NoRun } from "@/components/console/harness/NoRun";
import { resolveConfig } from "@/config";
import { updatePrompt } from "@/lib/catalog/agent-config/queries";
import { prompts } from "@/lib/catalog/agent-config/schema";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { createEvalsDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { render, visibleText } from "@/lib/views/tasks/test-support";
import { liveAnswersDeps } from "../arm-answers";
import { harnessEnabledForProject, harnessOrganizationIds } from "../gate";
import { runsOfPart } from "../home-model";
import { MAX_MEASURE_ANSWERS } from "../measure";
import { loadHarnessHome, loadHarnessRunPage } from "../page-load";
import { getHarnessRun, storeCandidate, updateHarnessRun } from "../queries";
import { type HarnessRunRow, harnessArmResults, harnessLiveTexts, harnessRuns } from "../schema";
import {
  type ShipAsMemberDeps,
  shipCandidateAsMember,
  withdrawPlaybookAsMember,
} from "../ship-as-member";
import { type StartAsMemberDeps, startHarnessRunAsMember } from "../start-as-member";
import type { LiveScores } from "../track";
import type { ArmName, CaseResult, StandInFacts } from "../types";
import type { OwnAgent } from "../untested";
import { BASE_TEXT, freeFunds, seedPrompt } from "./test-support";

const CONFIG_URL = "https://ratel.example.com/v1/agent-config";
const LESSON = { id: "ace-1", text: "Say the delivery date.", helpful: 16, harmful: 3 };
const STAND_IN: StandInFacts = {
  models: ["claude-haiku-5-5"],
  replacedModels: [],
  fidelity: { matched: 9, total: 12 },
  madeUpShare: 0.45,
  promptRecorded: true,
  notes: [],
};
/** One scorer: passed and runs before the ship, and after it. */
function liveScores(before: [number, number], after: [number, number]): LiveScores {
  const side = ([passed, runs]: [number, number]) => ({
    passed,
    runs,
    passRate: runs > 0 ? passed / runs : null,
  });
  const sides = { before: side(before), after: side(after) };
  return { total: sides, scorers: [{ id: "s", name: "Resolved", ...sides }], afterAny: after[1] };
}

async function setup(over: Partial<StartAsMemberDeps> = {}, enabled = true) {
  const { db } = await createEvalsDb();
  const prompt = await seedPrompt(db);
  const deps: StartAsMemberDeps = {
    findScope: async (projectId) =>
      projectId === PROJECT_ID
        ? { projectId, organizationId: ORGANIZATION_ID, userId: "user-1" }
        : null,
    isRestricted: async () => false,
    start: () => ({
      db,
      enabled: async () => enabled,
      funds: freeFunds,
      queue: async () => undefined,
    }),
    ...over,
  };
  const start = (input: object = {}) =>
    startHarnessRunAsMember(
      { projectId: PROJECT_ID, part: "prompt", promptId: prompt.id, ...input },
      deps,
    );
  const started = async (input?: object) => {
    const answer = await start(input);
    assert.ok(answer.ok, JSON.stringify(answer));
    return answer.runId;
  };
  const view = async (
    runId: string,
    scores: LiveScores = liveScores([0, 0], [0, 0]),
    ownAgent: OwnAgent = { ok: false, missing: "sandbox", why: "sandboxes are not on" },
  ) => {
    const track = { db, now: () => new Date(), scores: async () => scores };
    const proof = liveAnswersDeps(db);
    const model = await loadHarnessRunPage(
      PROJECT_ID,
      runId,
      db,
      track,
      proof,
      async () => ownAgent,
    );
    assert.ok(model);
    const html = render(
      createElement(HarnessRunView, {
        model,
        projectId: PROJECT_ID,
        canShip: true,
        configUrl: CONFIG_URL,
        newRun: createElement("button", { type: "button" }, "Start a new run"),
      }),
    );
    return { model, html, text: visibleText(html) };
  };
  return { db, start, started, view };
}

type T = Awaited<ReturnType<typeof setup>>;

/** Ends the run with these arms, one letter for each case: p(ass), f(ail) or i(nvalid). */
async function finish(
  { db }: T,
  runId: string,
  arms: Partial<Record<ArmName, string>>,
  {
    standIn = null as StandInFacts | null,
    outcome = {},
    costChange = null as number | null,
    /** Test cases that the run did not use, because the test stopped early. */
    unused = 0,
  } = {},
) {
  // The cases of the run, as rows of its dataset: the page shows what the person asked.
  const datasets = createDrizzleDatasetStore(db);
  const dataset = await datasets.create({
    projectId: PROJECT_ID,
    name: `Harness ${runId}`,
    description: null,
    query: { kind: "fixed" },
    createdBy: "test",
  });
  assert.ok(dataset !== "name_taken");
  const ids = [...(arms.baseline ?? ""), ...Array(unused).fill("")].map(
    (_, at) => `00000000-0000-4000-8000-${String(at).padStart(12, "0")}`,
  );
  const rows = await datasets.addRows(
    PROJECT_ID,
    dataset.id,
    ids.map((turnId, at) => ({
      kind: "trace" as const,
      name: `Turn ${at}`,
      labels: [],
      turnId,
      sourceOutput: null,
      content: {
        input: `Where is order ${at}?`,
        earlierTurns: [],
        toolFixtures: [],
        expectedOutput: null,
      },
    })),
    "test",
  );
  assert.ok(Array.isArray(rows));
  const testCases = ids.map((id, at) => ({
    id,
    sessionId: `s${at}`,
    failed: false,
    endedAt: new Date(0).toISOString(),
    evalCaseId: rows[at]?.id ?? null,
  }));
  const run = await updateHarnessRun(
    runId,
    {
      status: "scoring",
      methods: [arms.playbook ? "ace" : "gepa"],
      datasetId: dataset.id,
      evaluator: standIn ? "stand-in" : "sandbox",
      split: { seed: "s", train: [], validation: [], test: testCases },
    },
    db,
  );
  const prompt = arms.prompt
    ? await storeCandidate(
        run,
        "gepa",
        { kind: "prompt", text: `${BASE_TEXT}\nLook up the order first.`, summary: "" },
        db,
      )
    : null;
  const playbook = arms.playbook
    ? await storeCandidate(
        run,
        "ace",
        { kind: "playbook", playbook: { items: [LESSON] }, summary: "" },
        db,
      )
    : null;
  for (const [arm, letters] of Object.entries(arms) as Array<[ArmName, string]>) {
    const caseResults = [...letters].map((letter, at): CaseResult => {
      const result = letter === "p" ? "pass" : letter === "f" ? "fail" : "invalid";
      return { caseId: ids[at] ?? "", result };
    });
    const count = (one: CaseResult["result"]) =>
      caseResults.filter(({ result }) => result === one).length;
    const [passed, failed] = [count("pass"), count("fail")];
    await db.insert(harnessArmResults).values({
      projectId: PROJECT_ID,
      runId,
      arm,
      promptCandidateId: arm === "prompt" ? prompt?.id : null,
      playbookCandidateId: arm === "playbook" ? playbook?.id : null,
      status: "completed",
      evaluator: standIn ? "stand-in" : "sandbox",
      cases: letters.length,
      passed,
      failed,
      invalid: count("invalid"),
      passRate: passed / (passed + failed),
      caseResults,
      costUsd: 0.00077,
      latencyMs: 5200,
      costChange: arm === "baseline" ? null : costChange,
      standIn,
    });
  }
  await updateHarnessRun(runId, { status: "completed", finishedAt: new Date(), ...outcome }, db);
}

const NEW_PROMPT = { baseline: "fffffffffpppp", prompt: "pppppppppfpii" };
const PLAYBOOK = { baseline: "ffffffffpppp", playbook: "pfffffffpppp" };

test("a finished run answers what was trained, before and after, what changed, the proof and the full text, in this order", async () => {
  const t = await setup();
  const runId = await t.started();
  await finish(t, runId, NEW_PROMPT);
  const { model, html, text } = await t.view(runId);
  assert.deepEqual(
    model.arms?.map(({ arm, passed, scored, invalid }) => [arm, passed, scored, invalid]),
    [
      ["baseline", 4, 13, 0],
      ["prompt", 10, 11, 2],
    ],
  );
  const places = [
    "New system prompt passes 91% of your test cases. The old one passed 31%.",
    "4 of 13 cases passed",
    "10 of 11 cases passed",
    "Copy prompt",
    "Approve and ship",
    "What changed",
    "Proof",
    "The new system prompt",
    "How it was trained",
  ].map((words) => text.indexOf(words));
  assert.ok(!places.includes(-1), JSON.stringify(places));
  assert.deepEqual(
    places,
    places.toSorted((a, b) => a - b),
  );
  assert.deepEqual(
    [model.gain?.kind, model.gain?.headline],
    ["better", "+60 points, better than the old prompt"],
  );
  assert.match(html, /text-success[^>]*data-gain="better"/);
  assert.match(text, /The test proves it: 9 cases improved and 1 regressed/);
  assert.match(text, /the case that got worse/);
  assert.deepEqual(model.proof?.counts, { better: 9, worse: 1, same: 1, unscored: 2 });
  // Three of the better cases show, and each worse one does.
  assert.equal(html.match(/data-case="better"/g)?.length, 3);
  assert.equal(html.match(/data-case="worse"/g)?.length, 1);
  assert.match(text, /Show 6 more better cases/);
  assert.match(text, /Worse \(1\) Question Where is order 9\?/);
  assert.match(text, /All other cases \(3\)/);
  const worse = model.proof?.cases.find(({ change }) => change === "worse");
  assert.match(html, new RegExp(`/project/${PROJECT_ID}/traces/turns/${worse?.id}`));
  assert.equal(html.match(/data-interval/g)?.length, 2);
  assert.match(text, /95% interval: 13% to 58%/);
  assert.match(text, /Cost per answer \$0\.00077, was \$0\.00077/);
  assert.match(text, /5\.2\s?s/);
  // The name of the method is only in the closed part.
  assert.match(text, /Method GEPA/);
  const open = text.slice(0, text.indexOf("How it was trained"));
  assert.doesNotMatch(open, /GEPA|\bACE\b|\barms?\b|baseline|Shapley|SHAP|separat/i);
});

test("a result that the test does not prove says No clear gain, and Copy is not the main act", async () => {
  const t = await setup();
  const runId = await t.started({ part: "playbook" });
  await finish(t, runId, PLAYBOOK);
  const { model, html, text } = await t.view(runId);
  assert.equal(model.gain?.kind, "close");
  assert.match(
    text,
    /No clear gain\. With the playbook, your agent passes 42% of your test cases\. Without it, 33%\./,
  );
  assert.match(text, /The test cannot tell the two apart: 1 case improved and 0 regressed/);
  assert.match(
    text,
    /This test of 12 cases is too small to prove a gain of this size: with 0 regressed, at least 7 must improve/,
  );
  assert.match(text, /\+9 points, not proven/);
  assert.match(text, /Ratel does not advise you to use this text\. You can still copy it/);
  assert.match(text, /Copy playbook/);
  const result = html.slice(html.indexOf("data-result"), html.indexOf("data-changes"));
  assert.doesNotMatch(
    result,
    /text-success|bg-success|bg-accent/,
    "it does not look like a success",
  );
  assert.deepEqual(model.agentAnswers, { training: 0, test: 24 });
  assert.match(text, /Agent answers 0 to train and 24 to test/);
});

test("the result says how the cost of each answer changed, warns above 10%, and is silent when it is not known", async () => {
  const t = await setup();
  const shown = async (costChange: number | null) => {
    const runId = await t.started();
    await finish(t, runId, NEW_PROMPT, { costChange });
    const { html, text } = await t.view(runId);
    return {
      line: /Each answer costs about [^.]*\./.exec(text)?.[0] ?? null,
      kind: /data-cost="(\w+)"/.exec(html)?.[1] ?? null,
    };
  };
  assert.deepEqual(await shown(0.04), { line: "Each answer costs about 4% more.", kind: "ok" });
  assert.deepEqual(await shown(0.1), { line: "Each answer costs about 10% more.", kind: "ok" });
  assert.deepEqual(await shown(0.24), {
    line: "Each answer costs about 24% more.",
    kind: "warning",
  });
  assert.deepEqual(await shown(-0.2), { line: "Each answer costs about 20% less.", kind: "ok" });
  assert.deepEqual(await shown(0), { line: "Each answer costs about the same.", kind: "ok" });
  assert.deepEqual(await shown(null), { line: null, kind: null });
});

test("a test that stopped early says how many cases it used, and not that it was too small", async () => {
  const t = await setup();
  const runId = await t.started({ part: "playbook" });
  await finish(t, runId, PLAYBOOK, { unused: 3 });
  const { text } = await t.view(runId);
  assert.match(
    text,
    /1 case improved and 0 regressed.* The 3 cases that were left could not prove it/,
  );
  assert.match(text, /Test cases 12 of 15, .*The test stopped early/);
  assert.doesNotMatch(text, /too small/);
});

test("a test that waits for its next look shows as running, not as a result", async () => {
  const t = await setup();
  const runId = await t.started();
  await finish(t, runId, NEW_PROMPT, { unused: 47 });
  // One arm has its numbers and the other one waits, or both have them before the run decides.
  for (const waits of [true, false]) {
    await t.db
      .update(harnessRuns)
      .set({ status: "scoring", finishedAt: null })
      .where(eq(harnessRuns.id, runId));
    if (waits) {
      await t.db
        .update(harnessArmResults)
        .set({ status: "pending", cases: 40 })
        .where(eq(harnessArmResults.arm, "baseline"));
    } else {
      await t.db.update(harnessArmResults).set({ status: "completed" });
    }
    const { model, html, text } = await t.view(runId);
    assert.deepEqual([model.gain, model.proof], [null, null]);
    assert.match(text, /The run tests the new prompt/);
    assert.match(text, /After 20 and 40 cases the test stops if the result is clear/);
    assert.doesNotMatch(html, /data-result|data-gain|data-rate/);
    assert.doesNotMatch(text, /passes \d+% of your test cases/);
  }
});

test("the dialog of a measurement shows the cost of its 240 answers", async () => {
  const limit = `It asks your agent for at most ${MAX_MEASURE_ANSWERS} answers.`;
  const cost = `The agent answers cost about $4.80 at most: ${MAX_MEASURE_ANSWERS} answers at $0.02.`;
  const text = visibleText(render(createElement(MeasureCost, { limit, cost })));
  assert.match(text, /at most 240 answers.*\$4\.80 at most: 240 answers/);
});

test("a new prompt that is not in the Catalog is copied, not shipped", async () => {
  const t = await setup();
  const runId = await t.started({ promptId: null });
  await finish(t, runId, NEW_PROMPT);
  const { model, html, text } = await t.view(runId);
  assert.equal(model.prompt?.inCatalog, false);
  assert.match(model.prompt?.text ?? "", /Look up the order first\./);
  assert.match(text, /Copy the text into your agent, or add the prompt to the Catalog/);
  assert.match(text, /Copy prompt/);
  assert.match(html, /catalogs\/prompts\?new=1/);
  assert.doesNotMatch(text, /Approve and ship/);
});

test("the full text is on the page, and a note says that a person must read it", async () => {
  const t = await setup();
  const runId = await t.started();
  await finish(t, runId, NEW_PROMPT);
  const { text } = await t.view(runId);
  assert.match(text, /The new system prompt .*New Old Changes .*Look up the order first\./);
  assert.match(text, /1 new sentence, 1 sentence kept\. Added Look up the order first\./);
  const other = await t.started({ part: "playbook" });
  await finish(t, other, PLAYBOOK);
  const playbook = await t.view(other);
  assert.match(playbook.text, /1 new lesson\. Added Say the delivery date\./);
  assert.doesNotMatch(playbook.text, /New Old Changes/, "there was no playbook before");
  assert.match(
    playbook.model.playbook?.markdown ?? "",
    /^## Playbook[\s\S]*- Say the delivery date\./,
  );
  assert.match(text, /Read the full text .*before you use it/);
  assert.match(text, /learned to hide/);
});

test("a candidate has Approve and ship until it is live, and a support session has no button", async () => {
  const t = await setup();
  const runId = await t.started({ part: "playbook" });
  await finish(t, runId, PLAYBOOK);
  const before = await t.view(runId);
  assert.equal(before.text.match(/Approve and ship/g)?.length, 1);
  assert.match(before.html, /data-must-read/);
  assert.ok(before.html.includes(CONFIG_URL));
  const locked = visibleText(
    render(
      createElement(HarnessRunView, {
        model: before.model,
        projectId: PROJECT_ID,
        canShip: false,
        configUrl: CONFIG_URL,
      }),
    ),
  );
  assert.doesNotMatch(locked, /Approve and ship/);

  const candidateId = before.model.playbook?.ship.candidateId;
  const ship = (
    over: Partial<ShipAsMemberDeps> = {},
    projectId = PROJECT_ID,
    change = shipCandidateAsMember,
  ) =>
    change(
      { projectId, candidateId },
      {
        findScope: async (id) =>
          id === PROJECT_ID
            ? { projectId: id, organizationId: ORGANIZATION_ID, userId: "user-1" }
            : null,
        isRestricted: async () => false,
        ship: () => ({ db: t.db, enabled: async () => true, now: () => new Date() }),
        ...over,
      },
    );
  assert.equal((await ship({ isRestricted: async () => true })).ok, false);
  assert.equal((await ship({}, ORGANIZATION_ID)).ok, false);
  assert.deepEqual(await ship(), { ok: true, version: 1 });
  const { text } = await t.view(runId);
  assert.match(text, /Live: version 1, shipped/);
  assert.equal(before.model.live, null);
  // The live result is under the result of the test.
  assert.doesNotMatch(text, /before you use it/);
  assert.ok(text.indexOf("On live traffic") > text.indexOf("Copy playbook"));
  assert.ok(text.indexOf("On live traffic") < text.indexOf("What changed"));
  assert.match(text, /Not enough data\. 0 of 20 scored runs/);
  assert.match(text, /Predicted by the eval 33% 42%/);
  assert.doesNotMatch(text, /Measured on live traffic/);
  // The look did not keep a result yet, so the page tells none before the history does.
  const counted = liveScores([20, 50], [6, 40]);
  const early = await t.view(runId, counted);
  assert.match(early.text, /40 scored runs since it went live\. Ratel compares them/);
  assert.doesNotMatch(early.text, /Measured on live traffic/);
  await t.db
    .update(harnessLiveTexts)
    .set({ verdict: "worse", sides: { ...counted.total, scorers: counted.scorers } });
  const measured = await t.view(runId);
  assert.match(measured.text, /Worse on live traffic than before it went live/);
  assert.match(measured.text, /Measured on live traffic 40% of 50 runs 15% of 40 runs/);

  assert.doesNotMatch(before.text, /Withdraw/);
  assert.match(text, /Withdraw/);
  const restricted = { isRestricted: async () => true };
  assert.equal((await ship(restricted, PROJECT_ID, withdrawPlaybookAsMember)).ok, false);
  assert.equal((await ship({}, PROJECT_ID, withdrawPlaybookAsMember)).ok, true);
  const away = await t.view(runId);
  assert.match(away.text, /Not live now: version 1, shipped .*, ended .*Ship again/);
  assert.doesNotMatch(away.text, /Withdraw/);
  assert.doesNotMatch(text, /Approve and ship/);
});

test("a stand-in agent is named with its fidelity, and unreliable scores name no winner", async () => {
  const t = await setup();
  const runId = await t.started();
  await finish(t, runId, NEW_PROMPT, {
    standIn: { ...STAND_IN, oneStep: { cases: 5, of: 12 } },
    outcome: {
      outcomeCode: "unreliable",
      outcomeMessage: "It did what the traces show too rarely.",
    },
  });
  const { model, text } = await t.view(runId);
  assert.match(text, /A stand-in agent made the scores, not your own agent/);
  assert.match(text, /in 9 of 12 cases \(75%\)/);
  assert.match(text, /made up 45% of the tool answers/);
  assert.match(text, /5 of 12 cases are long tasks, scored on one step each/);
  assert.ok(text.indexOf("The scores are not reliable") < text.indexOf("This run has no result"));
  assert.match(text, /Not a result/);
  assert.equal(model.gain?.kind, "unreliable");
  assert.doesNotMatch(text, /points|better than the old/);
  assert.ok(model.arms?.every(({ verdict }) => verdict === null));
});

test("the gain names the live versions that it was measured on, for each part", async () => {
  const t = await setup();
  const against = async (id: string, set?: Partial<HarnessRunRow>) => {
    if (set) await t.db.update(harnessRuns).set(set).where(eq(harnessRuns.id, id));
    return (await t.view(id)).model.gain;
  };
  const prompt = await t.started();
  await finish(t, prompt, NEW_PROMPT);
  assert.equal((await against(prompt))?.against, "On top of prompt version 1 (support).");
  const live = { basePlaybook: { items: [LESSON] }, basePlaybookVersion: 2 };
  assert.equal(
    (await against(prompt, live))?.against,
    "On top of prompt version 1 (support), with playbook version 2 in both.",
  );
  const playbook = await t.started({ part: "playbook" });
  await finish(t, playbook, PLAYBOOK);
  assert.match((await t.view(playbook)).text, /On top of prompt version 1 \(support\), against no/);
  const replaced = await against(playbook, live);
  assert.match(replaced?.against ?? "", /against playbook version 2, which it replaces/);
  assert.deepEqual(replaced?.labels, { before: "Old playbook", after: "New playbook" });
});

test("a candidate that is out of date says which part changed and offers a new run", async () => {
  const t = await setup();
  const runId = await t.started({ part: "playbook" });
  await finish(t, runId, PLAYBOOK);
  const run = await getHarnessRun(PROJECT_ID, runId, t.db);
  await updatePrompt(PROJECT_ID, run?.promptId ?? "", undefined, { text: "Be brief." }, t.db);
  const { model } = await t.view(runId);
  assert.equal(model.playbook?.ship.changed, "prompt");
  const text = visibleText(
    render(
      createElement(HarnessRunView, {
        model,
        projectId: PROJECT_ID,
        canShip: true,
        configUrl: CONFIG_URL,
        newRun: "NEW RUN",
      }),
    ),
  );
  assert.match(text, /The live prompt changed after this run started.*NEW RUN/);
  assert.doesNotMatch(text, /Approve and ship/);
});

test("a run with no candidate says so, with what it tried, and has nothing to ship", async () => {
  const t = await setup();
  const runId = await t.started();
  await updateHarnessRun(
    runId,
    {
      status: "completed",
      methods: ["gepa"],
      outcomeCode: "no_candidate",
      outcomeMessage: "The run found nothing better than the agent as it is.",
      progress: { gepa: { phase: "done", steps: 3, state: { proposals: [{}, {}, {}] } } },
    },
    t.db,
  );
  const { model, html, text } = await t.view(runId);
  assert.match(text, /Nothing better found .*nothing better than the agent as it is/);
  assert.match(text, /Versions tried 3 prompts/);
  assert.equal(model.gain, null);
  assert.doesNotMatch(html, /data-result|data-gain|Approve and ship|Copy prompt/);
});

test("a lesson that Ratel could not test is there to copy, with no score, no advice and no approval", async () => {
  const t = await setup();
  const runId = await t.started({ part: "playbook" });
  const why = "A model made up 63% of the tool answers in the test.";
  const outcome = { outcomeCode: "untested", outcomeMessage: why };
  await finish(t, runId, PLAYBOOK, { standIn: STAND_IN, outcome });
  const { model, html, text } = await t.view(runId);
  assert.match(text, /Ratel could not test this lesson A model made up 63%/);
  assert.match(text, /not possible yet: sandboxes are not on\./);
  assert.match(text, /Not tested/);
  assert.match(text, /so you cannot approve it here/);
  assert.match(text, /Say the delivery date\./);
  assert.deepEqual([model.gain, model.proof, model.arms], [null, null, null]);
  assert.match(html, /Copy playbook/);
  assert.doesNotMatch(html, /data-gain|data-rate|Approve and ship|Nothing better found/);
  assert.doesNotMatch(text, /The score shows only|Start a new run/);

  const ready = await t.view(runId, undefined, { ok: true, evalId: "e" });
  assert.match(ready.text, /Your own agent can run in a sandbox.*Start a new run/);
  assert.match(ready.html, /<button type="button">Start a new run<\/button>/);

  const { choices, waiting } = await homeOf(t);
  const choice = choices.find(({ part }) => part === "playbook");
  assert.deepEqual([choice?.state.label, choice?.score, waiting.size], ["Not tested", null, 0]);
});

const homeOf = (t: T) =>
  loadHarnessHome(PROJECT_ID, t.db, { db: t.db, costs: async () => new Map() });

test("the page opens the part that waits for a person, and each choice has its score and its state", async () => {
  const t = await setup();
  const linesOf = async () => {
    const { choices, part, runs, waiting } = await homeOf(t);
    const html = render(createElement(HarnessChoices, { choices, current: part }));
    return { part, runs, waiting, html, text: visibleText(html) };
  };
  const none = await linesOf();
  assert.match(none.text, /System prompt No run yet Playbook No run yet/);
  assert.equal(none.part, "prompt");

  const prompt = await t.started();
  await finish(t, prompt, NEW_PROMPT);
  const playbook = await t.started({ part: "playbook" });
  await finish(t, playbook, PLAYBOOK);
  const both = await linesOf();
  assert.match(both.text, /System prompt 31% → to 91% Ready to copy/);
  assert.match(both.text, /Playbook 33% → to 42% No clear gain/);
  assert.equal(both.part, "prompt", "the proven result waits, also when it is not the newest run");
  assert.deepEqual([...both.waiting], [["prompt", prompt]]);
  assert.match(both.html, /aria-current="page"[^>]*href="[^"]*\/harness\/parts\/prompt"/);

  // A newer run that found nothing does not hide the result that waits.
  const newer = await t.started();
  assert.match((await linesOf()).text, /System prompt 31% → to 91% Ready to copy/);
  await updateHarnessRun(newer, { status: "completed", outcomeCode: "no_candidate" }, t.db);
  const { runs } = await linesOf();
  assert.deepEqual(
    [runsOfPart("prompt", runs, prompt).runId, runsOfPart("prompt", runs, null).runId],
    [prompt, newer],
  );
  assert.deepEqual(
    runsOfPart("prompt", runs, prompt).earlier.map(({ id }) => id),
    [newer],
  );
  // A run of the other part is no result of this one.
  assert.equal(
    runsOfPart(
      "playbook",
      runs.filter(({ part }) => part === "prompt"),
      null,
    ).runId,
    null,
  );
});

test("each empty state has its own words and its next step", async () => {
  const t = await setup();
  const view = (over: Partial<Parameters<typeof NoRun>[0]>) =>
    visibleText(
      render(
        createElement(NoRun, {
          part: "prompt",
          hasTraces: true,
          blocked: null,
          playbookHref: "/playbook",
          start: "START",
          ...over,
        }),
      ),
    );
  assert.match(view({ hasTraces: false }), /No traces yet .*Send your first trace/);
  assert.match(view({}), /No run has trained the system prompt yet .*publishes nothing\. START/);
  assert.match(view({ part: "playbook" }), /trained the playbook yet .*short lessons.* START/);
  assert.equal((await homeOf(t)).hasTraces, false);

  // A project whose traces show no prompt can train the playbook only.
  await t.db.delete(prompts);
  const runId = await t.started({ promptId: null });
  await updateHarnessRun(
    runId,
    {
      status: "refused",
      outcomeCode: "no_recorded_prompt",
      outcomeMessage: "The traces have no system prompt.",
      finishedAt: new Date(),
    },
    t.db,
  );
  const home = await homeOf(t);
  assert.match(home.promptBlocked ?? "", /do not show the prompt\. You can train the playbook/);
  assert.match(
    view({ blocked: home.promptBlocked }),
    /no system prompt to train .*Open the playbook/,
  );
  assert.match((await t.view(runId)).text, /The run stopped .*have no system prompt/);
});

test("a run in progress says what it does now", async () => {
  const t = await setup();
  const runId = await t.started();
  assert.match((await t.view(runId)).text, /The run waits to start/);
  await updateHarnessRun(
    runId,
    {
      status: "training",
      progress: { gepa: { phase: "training", steps: 2, state: { proposals: [{}] } } },
    },
    t.db,
  );
  assert.match(
    (await t.view(runId)).text,
    /The run learns a better prompt .*Until now: 1 prompt tried/,
  );
  const test = Array.from({ length: 4 }, (_, at) => ({
    id: `00000000-0000-4000-8000-00000000000${at}`,
    sessionId: `s${at}`,
    failed: false,
    endedAt: new Date(0).toISOString(),
    evalCaseId: null,
  }));
  const split = { seed: "s", train: [], validation: [], test };
  await updateHarnessRun(runId, { status: "scoring", evaluator: "stand-in", split }, t.db);
  const { html, text } = await t.view(runId);
  assert.match(
    text,
    /The run tests the new prompt .*the same test cases .* at most 4\. 0 of at most 8 test answers are done/,
  );
  assert.match(html, /role="progressbar"/);
  const { runs, prompts: catalog, choices } = await homeOf(t);
  assert.deepEqual(
    catalog.map(({ name }) => name),
    ["support"],
  );
  assert.equal(choices[0]?.state.label, "Testing");
  assert.match(visibleText(render(createElement(HarnessRuns, { runs }))), /Prompt support Testing/);
  assert.equal(await loadHarnessRunPage(ORGANIZATION_ID, runId, t.db), null);
});

test("a member starts a run; a stranger, a support session and a project without the switch do not", async () => {
  const t = await setup();
  const run = await getHarnessRun(PROJECT_ID, await t.started(), t.db);
  assert.deepEqual([run?.startedBy, run?.part, run?.methods], ["user-1", "prompt", ["gepa"]]);
  assert.equal((await t.start({ part: undefined })).ok, false, "nothing picks a part");
  for (const [refused, why] of [
    [await t.start(), /goes on/],
    [await t.start({ projectId: ORGANIZATION_ID }), /no such project/],
    [await (await setup({ isRestricted: async () => true })).start(), /support session/],
    [await (await setup({}, false)).start(), /not on/],
  ] as const) {
    assert.ok(!refused.ok);
    assert.match(refused.message, why);
  }
  assert.equal((await t.db.select().from(harnessRuns)).length, 1);
});

test("Harness is off by default, and FF_HARNESS=1 turns it on", async () => {
  assert.equal(await harnessEnabledForProject("p1", { config: resolveConfig() }), false);
  assert.deepEqual(await harnessOrganizationIds([{ id: "o1" }], { config: resolveConfig() }), []);
  const config = resolveConfig({ env: { FF_HARNESS: "1" } });
  assert.equal(await harnessEnabledForProject("p1", { config }), true);
  assert.deepEqual(await harnessOrganizationIds([{ id: "o1" }], { config }), ["o1"]);
});
