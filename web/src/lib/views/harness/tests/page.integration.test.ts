import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { createElement } from "react";
import { HarnessRuns } from "@/components/console/harness/HarnessRuns";
import { HarnessRunView } from "@/components/console/harness/HarnessRunView";
import { resolveConfig } from "@/config";
import { updatePrompt } from "@/lib/catalog/agent-config/queries";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { createEvalsDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { render, visibleText } from "@/lib/views/tasks/test-support";
import { harnessEnabledForProject, harnessOrganizationIds } from "../gate";
import type { Suggestion } from "../map-model";
import { loadHarnessList, loadHarnessRunPage } from "../page-load";
import { noRunText, runsOfPart } from "../page-model";
import { getHarnessRun, storeCandidate, updateHarnessRun } from "../queries";
import { type HarnessRunRow, harnessArmResults, harnessRuns } from "../schema";
import {
  type ShipAsMemberDeps,
  shipCandidateAsMember,
  withdrawPlaybookAsMember,
} from "../ship-as-member";
import { type StartAsMemberDeps, startHarnessRunAsMember } from "../start-as-member";
import type { LiveScores } from "../track";
import type { ArmName, CaseResult, StandInFacts } from "../types";
import { BASE_TEXT, seedPrompt } from "./test-support";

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
  const view = async (runId: string, scores: LiveScores = liveScores([0, 0], [0, 0])) => {
    const model = await loadHarnessRunPage(PROJECT_ID, runId, db, {
      db,
      now: () => new Date(),
      scores: async () => scores,
    });
    assert.ok(model);
    const html = render(
      createElement(HarnessRunView, {
        model,
        projectId: PROJECT_ID,
        canShip: true,
        configUrl: CONFIG_URL,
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
  { standIn = null as StandInFacts | null, outcome = {} } = {},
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
  const ids = [...(arms.baseline ?? "")].map(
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
      standIn,
    });
  }
  await updateHarnessRun(runId, { status: "completed", finishedAt: new Date(), ...outcome }, db);
}

const NEW_PROMPT = { baseline: "fffffffffpppp", prompt: "pppppppppfpii" };
const PLAYBOOK = { baseline: "ffffffffpppp", playbook: "pfffffffpppp" };

test("a finished run shows the gain first, then what to ship, and closed the interval of both arms cost, time, and the cases that changed", async () => {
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
  const at = (mark: string) => html.indexOf(mark);
  assert.ok(at('data-summary="better"') >= 0 && at("data-summary") < at("data-to-ship"));
  assert.ok(at("data-to-ship") < at("data-details") && at("Approve and ship") < at("data-details"));
  assert.deepEqual(
    [model.gain?.kind, model.gain?.headline],
    ["better", "+60 points, better than the old prompt"],
  );
  assert.match(html, /text-success[^>]*data-gain="better"/);
  assert.match(text, /Gained in the test Before 31% after 91%/);
  assert.match(text, /The test proves it: 9 cases improved and 1 regressed/);
  assert.match(text, /Test cases 9 better, 1 worse/);
  assert.match(text, /Cost per answer \$0\.00077, was \$0\.00077/);
  assert.match(text, /Read this before you ship: 1 case got worse Where is order 9\?/);
  assert.equal(html.match(/data-interval/g)?.length, 2);
  assert.match(text, /95% interval: 13% to 58%/);
  assert.match(text, /\$0\.00077/);
  assert.match(text, /5\.2\s?s/);
  assert.match(text, /Method: GEPA/);
  const [baseline, prompt] = model.arms ?? [];
  assert.equal(baseline?.verdict, null);
  assert.equal(prompt?.verdict?.kind, "better");
  assert.deepEqual(
    prompt?.worse.map(({ ask }) => ask),
    ["Where is order 9?"],
  );
  assert.equal(prompt?.better.length, 9);
  assert.match(html, new RegExp(`/project/${PROJECT_ID}/traces/turns/${prompt?.worse[0]?.id}`));

  const other = await t.started({ part: "playbook" });
  await finish(t, other, PLAYBOOK);
  const close = await t.view(other);
  assert.equal(close.model.arms?.[1]?.verdict?.kind, "close");
  assert.match(close.text, /Too close to separate: 1 case improved and 0 regressed/);
  assert.match(
    close.text,
    /This test of 12 cases is too small to prove a gain of this size: with 0 regressed, at least 7 must improve/,
  );
  // An unproven gain does not look like a success.
  assert.match(close.text, /\+9 points, not proven/);
  assert.match(close.html, /data-summary="close"/);
  assert.doesNotMatch(close.text, /Gained in the test/);
  assert.doesNotMatch(close.html, /text-success|bg-success(?!-)/);
  assert.deepEqual(close.model.agentAnswers, { training: 0, test: 24 });
  assert.match(close.text, /Agent answers: 0 to learn, 24 to test/);
});

test("a new prompt that is not in the Catalog is copied, not shipped", async () => {
  const t = await setup();
  const runId = await t.started({ promptId: null });
  await finish(t, runId, NEW_PROMPT);
  const { model, html, text } = await t.view(runId);
  assert.equal(model.prompt?.inCatalog, false);
  assert.match(model.prompt?.text ?? "", /Look up the order first\./);
  assert.match(text, /Copy the text into your agent, or add the prompt to the Catalog/);
  assert.match(text, /Copy the prompt/);
  assert.match(html, /catalogs\/prompts\?new=1/);
  assert.doesNotMatch(text, /Approve and ship/);
});

test("the learned text is with the score, under a note that a person must read it", async () => {
  const t = await setup();
  const runId = await t.started();
  await finish(t, runId, NEW_PROMPT);
  const { html, text } = await t.view(runId);
  assert.match(html, /data-diff-row="add"[^>]*>.*?Look up the order first\./);
  assert.match(html, /data-diff-row="same"[^>]*>.*?You are a support agent\./);
  const other = await t.started({ part: "playbook" });
  await finish(t, other, PLAYBOOK);
  assert.match((await t.view(other)).text, /Say the delivery date\./);
  assert.match(text, /A person must read this text before it goes live/);
  assert.match(text, /learned to hide/);
  assert.ok(html.indexOf("data-must-read") < html.indexOf("Approve and ship"));
});

test("a candidate has Approve and ship until it is live, and a support session has no button", async () => {
  const t = await setup();
  const runId = await t.started({ part: "playbook" });
  await finish(t, runId, PLAYBOOK);
  const before = await t.view(runId);
  assert.equal(before.text.match(/Approve and ship/g)?.length, 1);
  assert.match(before.html, /Copy as Markdown/);
  assert.match(before.html, /data-to-ship/);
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
  // The live result takes the place of what to ship.
  const shipped = await t.view(runId);
  assert.doesNotMatch(shipped.html, /data-to-ship/);
  assert.match(text, /The lessons that you shipped/);
  assert.match(text, /On live traffic/);
  assert.match(text, /Not enough data\. 0 of 20 scored runs/);
  assert.match(text, /Predicted by the eval 33% 42%/);
  assert.doesNotMatch(text, /Measured on live traffic/);
  const measured = await t.view(runId, liveScores([20, 50], [6, 40]));
  assert.match(measured.text, /Worse on live traffic than before the ship/);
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
  assert.ok(text.indexOf("The scores are not reliable") < text.indexOf("Measured in the test"));
  assert.match(text, /Not a result/);
  assert.equal(model.gain?.kind, "unreliable");
  assert.doesNotMatch(text, /Gained in the test|points|better than/);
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
  assert.match(text, /No candidate .*nothing better than the agent as it is/);
  assert.match(text, /Prompts tried 3/);
  assert.equal(model.gain, null);
  assert.doesNotMatch(html, /data-to-ship|data-gain|Approve and ship/);
});

test("a part opens with the result that waits, else with its newest run, else with the reason", async () => {
  const t = await setup();
  const prompt = await t.started();
  await updateHarnessRun(prompt, { status: "completed" }, t.db);
  const playbook = await t.started({ part: "playbook" });
  await updateHarnessRun(playbook, { status: "completed" }, t.db);
  const newer = await t.started();
  const { runs } = await loadHarnessList(PROJECT_ID, t.db, {
    db: t.db,
    costs: async () => new Map(),
  });
  const ids = ({ runId, earlier }: ReturnType<typeof runsOfPart>) => [
    runId,
    earlier.map(({ id }) => id),
  ];
  assert.deepEqual(ids(runsOfPart("prompt", runs, [])), [newer, [prompt]]);
  assert.deepEqual(ids(runsOfPart("prompt", runs, [{ runId: prompt } as Suggestion])), [
    prompt,
    [newer],
  ]);
  assert.deepEqual(ids(runsOfPart("playbook", runs, [])), [playbook, []]);
  // A run of the other part is no result of this one.
  const only = runs.filter((run) => run.part === "prompt");
  assert.deepEqual(ids(runsOfPart("playbook", only, [])), [null, []]);
  assert.match(noRunText("playbook"), /No run has improved the playbook yet/);
  assert.match(noRunText("prompt"), /No run has improved the prompt yet/);
});

test("the list has each run with its state, methods and date, and an open run its progress", async () => {
  const t = await setup();
  const runId = await t.started();
  const { runs, prompts, advice } = await loadHarnessList(PROJECT_ID, t.db, {
    db: t.db,
    costs: async () => new Map(),
  });
  assert.deepEqual(
    prompts.map(({ name }) => name),
    ["support"],
  );
  const text = visibleText(render(createElement(HarnessRuns, { runs, canStart: true })));
  assert.match(text, /Prompt support Waiting GEPA/);
  for (const part of ["prompt", "playbook"] as const) {
    assert.match(advice.parts[part].label, /Nothing new, wait/);
    assert.match(advice.parts[part].reason, /A run goes on now/);
  }
  assert.match(text, /UTC/);
  await updateHarnessRun(runId, { status: "training" }, t.db);
  assert.match((await t.view(runId)).text, /GEPA Waiting, 0 steps/);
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
