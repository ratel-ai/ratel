import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { createElement } from "react";
import { HarnessRuns } from "@/components/console/harness/HarnessRuns";
import { HarnessRunView } from "@/components/console/harness/HarnessRunView";
import { resolveConfig } from "@/config";
import { createDrizzleDatasetStore } from "@/lib/views/evals/adapters/drizzle-dataset-store";
import { createEvalsDb, ORGANIZATION_ID, PROJECT_ID } from "@/lib/views/evals/tests/support";
import { render, visibleText } from "@/lib/views/tasks/test-support";
import { contributionOf } from "../contribution";
import { harnessEnabledForProject, harnessOrganizationIds } from "../gate";
import { HARNESS_METHODS } from "../methods";
import { loadHarnessList, loadHarnessRunPage } from "../page-load";
import { armResultsOf, getHarnessRun, storeCandidate, updateHarnessRun } from "../queries";
import { harnessArmResults, harnessRuns } from "../schema";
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
      methods: HARNESS_METHODS,
      queue: async () => undefined,
    }),
    ...over,
  };
  const start = (input: object = {}) =>
    startHarnessRunAsMember(
      { projectId: PROJECT_ID, methods: ["gepa", "ace"], promptId: prompt.id, ...input },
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
      promptCandidateId: arm === "prompt" || arm === "both" ? prompt?.id : null,
      playbookCandidateId: arm === "playbook" || arm === "both" ? playbook?.id : null,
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

const FOUR = {
  baseline: "ffffffffpppp",
  prompt: "ppppppppfppp",
  playbook: "pfffffffpppp",
  both: "ppppppppppii",
};

test("a finished run shows four arms with interval, cost, time, and the cases that changed", async () => {
  const t = await setup();
  const runId = await t.started();
  await finish(t, runId, FOUR);
  const { model, html, text } = await t.view(runId);
  assert.deepEqual(
    model.arms?.map(({ arm, passed, scored, invalid }) => [arm, passed, scored, invalid]),
    [
      ["baseline", 4, 12, 0],
      ["prompt", 11, 12, 0],
      ["playbook", 5, 12, 0],
      ["both", 10, 10, 2],
    ],
  );
  assert.equal(html.match(/data-interval/g)?.length, 4);
  assert.match(text, /95% interval: 14% to 61%/);
  assert.match(text, /\$0\.00077/);
  assert.match(text, /5\.2\s?s/);
  const [baseline, prompt, playbook] = model.arms ?? [];
  assert.equal(baseline?.verdict, null);
  assert.equal(prompt?.verdict?.kind, "better");
  assert.deepEqual(
    prompt?.worse.map(({ ask }) => ask),
    ["Where is order 8?"],
  );
  assert.equal(prompt?.better.length, 8);
  assert.match(html, new RegExp(`/project/${PROJECT_ID}/traces/turns/${prompt?.worse[0]?.id}`));
  assert.equal(playbook?.verdict?.kind, "close");
  assert.match(text, /Too close to the baseline to separate: 1 case improved and 0 regressed/);
  assert.match(text, /Prompt and Both are too close to separate\./);
});

test("a run with four arms shows the share of each candidate, as get_harness_run gives it", async () => {
  const t = await setup();
  const runId = await t.started();
  await finish(t, runId, FOUR);
  const { model, html, text } = await t.view(runId);
  const run = await getHarnessRun(PROJECT_ID, runId, t.db);
  // What the MCP operation returns: the same function, on the same rows, with the same seed.
  const mcp = contributionOf(await armResultsOf(runId, t.db), run?.seed ?? "");
  assert.ok(mcp && model.gain?.state === "shares");
  assert.equal(model.gain.cases, 10);
  assert.deepEqual(
    model.gain.rows.map(({ share, low, high }) => ({ share, low, high })),
    [mcp.prompt, mcp.playbook],
  );
  assert.match(html, /data-gain="shares"/);
  // The ten valid cases: baseline 2, prompt 9, playbook 3, both 10.
  assert.match(text, /Prompt from GEPA \+70 points \+\d+ to \+\d+/);
  assert.match(text, /Playbook from ACE \+10 points -?\d+ to \+\d+/);
  assert.match(text, /on the 10 cases with a result in all four arms/);
});

test("the page says in words what the playbook adds to the new prompt", async () => {
  const words = async (prompt: string, both: string) => {
    const t = await setup();
    const runId = await t.started();
    await finish(t, runId, { baseline: "ffffffff", prompt, playbook: "ppffffff", both });
    return (await t.view(runId)).text;
  };
  assert.match(
    await words("pppppppf", "pppppppf"),
    /the playbook adds nothing: no case has another result/,
  );
  assert.match(
    await words("ppppppff", "pppppfpf"),
    /does not show that the playbook adds anything: 1 case improved and 1 regressed/,
  );
  assert.match(
    await words("ppffffff", "pppppppp"),
    /the playbook still helps: 6 cases improved and 0 regressed/,
  );
  assert.match(
    await words("pppppppp", "ppffffff"),
    /the playbook does harm: 0 cases improved and 6 regressed/,
  );
});

test("a run without four scored arms shows no share and says why", async () => {
  const t = await setup();
  const runId = await t.started();
  await finish(t, runId, { baseline: "ff", prompt: "pp" });
  const { model, html, text } = await t.view(runId);
  assert.equal(model.gain?.state, "none");
  assert.match(
    text,
    /No share: a share needs the score of all four arms\. ACE gave no candidate\./,
  );
  assert.doesNotMatch(html, /Share of the gain/);

  const failed = await setup();
  const other = await failed.started();
  await finish(failed, other, FOUR);
  const both = eq(harnessArmResults.arm, "both");
  await failed.db
    .update(harnessArmResults)
    .set({ status: "pending", caseResults: null })
    .where(both);
  assert.match((await failed.view(other)).text, /all four arms\. The scoring goes on\./);
  await failed.db.update(harnessArmResults).set({ status: "failed" }).where(both);
  assert.match((await failed.view(other)).text, /all four arms\. Both could not be scored\./);
});

test("the learned text is with the score, under a note that a person must read it", async () => {
  const t = await setup();
  const runId = await t.started();
  await finish(t, runId, FOUR);
  const { html, text } = await t.view(runId);
  assert.match(html, /data-diff-row="add"[^>]*>.*?Look up the order first\./);
  assert.match(html, /data-diff-row="same"[^>]*>.*?You are a support agent\./);
  assert.match(text, /Say the delivery date\. 16 3/);
  assert.match(text, /A person must read this text before it goes live/);
  assert.match(text, /learned to hide/);
});

test("each candidate has Approve and ship until it is live, and a support session has no button", async () => {
  const t = await setup();
  const runId = await t.started();
  await finish(t, runId, FOUR);
  const before = await t.view(runId);
  assert.equal(before.text.match(/Approve and ship/g)?.length, 2);
  assert.match(before.html, /Copy as Markdown/);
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
  assert.equal(text.match(/Approve and ship/g)?.length, 1);
});

test("a stand-in agent is named with its fidelity, and unreliable scores name no winner", async () => {
  const t = await setup();
  const runId = await t.started();
  await finish(t, runId, FOUR, {
    standIn: STAND_IN,
    outcome: {
      outcomeCode: "unreliable",
      outcomeMessage: "It did what the traces show too rarely.",
    },
  });
  const { model, text } = await t.view(runId);
  assert.match(text, /A stand-in agent made these scores, not your own agent/);
  assert.match(text, /in 9 of 12 cases \(75%\)/);
  assert.match(text, /made up 45% of the tool answers/);
  assert.match(text, /The scores are not reliable/);
  assert.ok(model.arms?.every(({ verdict }) => verdict === null));
  assert.equal(model.comparison, null);
  assert.equal(model.gain?.state, "none");
  assert.match(text, /No share: the scores of this run are not reliable\./);
});

test("an arm without a candidate says why it has no score", async () => {
  const t = await setup();
  const runId = await t.started({ methods: ["ace"] });
  await finish(t, runId, { baseline: "ff", playbook: "pp" });
  const { model, text } = await t.view(runId);
  assert.deepEqual(
    model.arms?.map(({ state }) => state),
    ["scored", "missing", "scored", "missing"],
  );
  assert.match(text, /No share: .* GEPA was not in this run\./);
  assert.equal(model.comparison, null);
});

test("the list has each run with its state, methods and date, and an open run its progress", async () => {
  const t = await setup();
  const runId = await t.started();
  const { runs, prompts } = await loadHarnessList(PROJECT_ID, t.db);
  assert.deepEqual(
    prompts.map(({ name }) => name),
    ["support"],
  );
  const text = visibleText(render(createElement(HarnessRuns, { runs, canStart: true })));
  assert.match(text, /support Waiting GEPA and ACE/);
  assert.match(text, /UTC/);
  assert.match((await t.view(runId)).text, /GEPA Waiting, 0 steps/);
  assert.equal(await loadHarnessRunPage(ORGANIZATION_ID, runId, t.db), null);
});

test("a member starts a run; a stranger, a support session and a project without the switch do not", async () => {
  const t = await setup();
  const run = await getHarnessRun(PROJECT_ID, await t.started(), t.db);
  assert.deepEqual([run?.startedBy, run?.methods], ["user-1", ["gepa", "ace"]]);
  for (const [refused, why] of [
    [await t.start(), /goes on/],
    [await t.start({ methods: [] }), /Choose a method/],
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
