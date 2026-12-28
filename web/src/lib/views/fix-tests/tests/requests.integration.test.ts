import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFixFacts, stateOf } from "@/lib/agents/fix-requests/inputs";
import { type ReconcileDeps, reconcileFixRequests } from "@/lib/agents/fix-requests/reconcile";
import { proposePromptEdits } from "@/lib/views/prompt-edits/draft";
import { loadPromptEditFixes } from "@/lib/views/prompt-edits/fixes";
import { promptEditProposals } from "@/lib/views/prompt-edits/schema";
import {
  type Db,
  failedRuns,
  fixedModel,
  GOOD_REPLY,
  ORG,
  PROJECT,
  setupPromptEdits,
} from "@/lib/views/prompt-edits/test-support";
import { type TestFixDeps, testFixNow } from "../actions";
import { MIN_TEST_CASES } from "../domain/result";
import type { FixTestView, TestableFixes } from "../facts";
import { fixTests } from "../schema";
import type { PromptTestSubject } from "../start";
import { autoTestFixes } from "../wiring";

/**
 * A prompt edit is tested before a person is asked (RTL-2304): the reconcile job starts its test,
 * the stage follows the test, and only a test that passes every gate opens an approval request.
 */

const NOW = new Date("2026-12-11T00:00:00Z");

function view(over: Partial<FixTestView> = {}): FixTestView {
  return {
    state: "done",
    method: null,
    gates: [
      { code: "versions", ok: true, text: "Every run read support-agent from Ratel." },
      { code: "inputs", ok: true, text: "current" },
      { code: "coverage", ok: true, text: `${MIN_TEST_CASES} cases were compared on both runs.` },
      { code: "regressions", ok: true, text: "No case regressed." },
    ],
    changed: {
      fixed: [{ caseId: "c1", name: "refund twice" }],
      regressed: [],
      unchanged: 4,
      inconclusive: 0,
    },
    cases: [],
    caseTrials: {},
    coverage: { compared: MIN_TEST_CASES, required: MIN_TEST_CASES },
    nextAction: "Every gate passes. A reviewer approves or rejects the fix.",
    passed: true,
    refusal: null,
    testId: "test-1",
    links: { comparison: null, baseline: null, candidate: null },
    trialLinks: {},
    experimentIds: ["exp-b", "exp-c"],
    ...over,
  };
}

async function readyProposal() {
  const setup = await setupPromptEdits();
  await proposePromptEdits(PROJECT, {
    db: setup.db,
    runs: { failedRuns: async () => failedRuns(4) },
    model: fixedModel(GOOD_REPLY),
    now: () => NOW,
    dailyBudgetUsd: 10,
    actor: "ratel",
  });
  const [proposal] = await setup.db.select().from(promptEditProposals);
  assert.equal(proposal?.status, "ready");
  return { ...setup, proposal: proposal! };
}

function deps(db: Db, tests: () => FixTestView | null) {
  const started: PromptTestSubject[] = [];
  const value: ReconcileDeps = {
    db,
    loadFixes: async () => ({ open: await loadPromptEditFixes(PROJECT, NOW, db), failed: [] }),
    cards: {
      post: async () => ({ ok: false }) as never,
      expire: async () => ({ ok: true }) as never,
    },
    now: () => new Date(),
    autoTest: async (_projectId, subjects) => {
      started.push(...subjects.values());
    },
    tests: async (_projectId: string, testable: TestableFixes) => {
      const one = tests();
      return new Map(one ? [...testable.keys()].map((fixId) => [fixId, one]) : []);
    },
  };
  return { value, started };
}

async function requests(client: { query: <T>(q: string) => Promise<{ rows: T[] }> }) {
  return (
    await client.query<{
      decision: string;
      status: string;
      close_reason: string | null;
      question: string;
    }>("select decision, status, close_reason, question from fix_requests order by created_at")
  ).rows;
}

test("the reconcile job starts the test of a ready prompt edit, pinning its base version and its candidate", async () => {
  const { db, client, proposal, promptId } = await readyProposal();
  const { value, started } = deps(db, () => null);
  await reconcileFixRequests(PROJECT, value);
  assert.equal(started.length, 1);
  const [base] = (
    await client.query<{ id: string }>(
      `select id from prompt_versions where prompt_id = '${promptId}' and version = 1`,
    )
  ).rows;
  assert.equal(started[0]?.baseline.versionId, base?.id);
  assert.equal(started[0]?.candidate.versionId, proposal.candidateId);
  assert.equal(started[0]?.promptName, "support-agent");
  // Not tested yet: no person is asked.
  assert.deepEqual(await requests(client), []);
});

test("a running test is testing, and asks nobody", async () => {
  const { db, client } = await readyProposal();
  const { value } = deps(db, () => view({ state: "running", passed: false, gates: [] }));
  await reconcileFixRequests(PROJECT, value);
  const facts = await loadFixFacts(PROJECT, db, { tests: value.tests });
  const [fix] = await loadPromptEditFixes(PROJECT, NOW, db);
  assert.equal(stateOf(fix!, facts).stage, "testing");
  assert.deepEqual(await requests(client), []);
});

test("a test that passes every gate opens one approval request; a new test makes it obsolete", async () => {
  const { db, client } = await readyProposal();
  let current = view();
  const { value } = deps(db, () => current);
  await reconcileFixRequests(PROJECT, value);
  await reconcileFixRequests(PROJECT, value);
  const first = await requests(client);
  assert.deepEqual(
    first.map((row) => [row.decision, row.status]),
    [["approve", "open"]],
  );
  current = view({ testId: "test-2", experimentIds: ["exp-b2", "exp-c2"] });
  await reconcileFixRequests(PROJECT, value);
  const after = await requests(client);
  assert.deepEqual(
    after.map((row) => [row.decision, row.status, row.close_reason]),
    [
      ["approve", "closed", "obsolete"],
      ["approve", "open", null],
    ],
  );
});

test("a test whose runs used the code fallback blocks the fix and asks for input with the reason", async () => {
  const { db, client } = await readyProposal();
  const { value } = deps(db, () =>
    view({
      passed: false,
      gates: [
        {
          code: "versions",
          ok: false,
          text: "5 of 5 candidate runs did not read the prompt support-agent from Ratel: they used the code fallback.",
        },
        { code: "inputs", ok: true, text: "current" },
        {
          code: "coverage",
          ok: false,
          text: `Only 3 of ${MIN_TEST_CASES} required cases were compared on both runs.`,
        },
        { code: "regressions", ok: true, text: "No case regressed." },
      ],
    }),
  );
  await reconcileFixRequests(PROJECT, value);
  const [row] = await requests(client);
  assert.equal(row?.decision, "input");
  assert.match(row?.question ?? "", /code fallback/);
  assert.match(row?.question ?? "", /Only 3 of 5/);
});

test("test_fix's action starts the test of a testable fix once, and refuses another fix", async () => {
  const { db, proposal } = await readyProposal();
  const evalsOff = { enabled: async () => false } as never;
  const started: string[] = [];
  const fake = {
    db,
    experiments: {
      sandboxes: { enabled: async () => true },
      evals: { list: async () => [] },
      experiments: { list: async () => [] },
    } as unknown as TestFixDeps["experiments"],
    limits: { check: async () => ({ ok: true as const }) },
    runsToday: async () => 0,
    configReads: async () => new Map(),
    mayCopyContent: async () => true,
    afterStart: async (projectId: string) => {
      started.push(projectId);
    },
    now: () => NOW,
  };
  const input = {
    projectId: PROJECT,
    organizationId: ORG,
    fixId: `prompt:${proposal.id}`,
    actor: "user_1",
  };
  const first = await testFixNow(input, fake);
  assert.ok(first.ok);
  // No eval reads the prompt yet: the test is kept as refused with the reason.
  assert.equal(first.test.refusalCode, "no_eval");
  const second = await testFixNow(input, fake);
  assert.ok(second.ok);
  assert.equal(second.created, true, "a refused test starts again when a person asks");
  assert.deepEqual(started, [PROJECT, PROJECT]);
  const other = await testFixNow(
    { ...input, fixId: "prompt:00000000-0000-4000-8000-000000000000" },
    fake,
  );
  assert.deepEqual(other.ok ? null : other.error, "not_found");
  const off = await testFixNow(input, {
    ...fake,
    experiments: { ...fake.experiments, sandboxes: evalsOff },
  });
  assert.deepEqual(off.ok ? null : off.error, "sandboxes_off");
});

test("an automatic test never replaces a person's test of the same version", async () => {
  const { db, proposal } = await readyProposal();
  const [fix] = await loadPromptEditFixes(PROJECT, NOW, db);
  const facts = await loadFixFacts(PROJECT, db, { tests: async () => new Map() });
  const subject = facts.testable.get(fix!.id);
  assert.ok(subject);
  await db.insert(fixTests).values({
    projectId: PROJECT,
    fixId: fix!.id,
    testKey: "named-eval-key",
    versionKey: subject.versionKey,
    status: "running",
    promptName: subject.promptName,
    baselineVersionId: subject.baseline.versionId,
    baselineLabel: "v1",
    candidateVersionId: subject.candidate.versionId,
    candidateLabel: "candidate on v1",
    startedBy: "user_1",
  });
  const started: string[] = [];
  const fake = {
    db,
    experiments: {
      sandboxes: { enabled: async () => true },
    } as unknown as TestFixDeps["experiments"],
    limits: { check: async () => ({ ok: true as const }) },
    runsToday: async () => 0,
    configReads: async () => new Map(),
    mayCopyContent: async () => true,
  };
  const result = await autoTestFixes(PROJECT, facts.testable, {
    ...fake,
    experiments: new Proxy(fake.experiments, {
      get(target, key) {
        if (key === "sandboxes") return target.sandboxes;
        started.push(String(key));
        return {};
      },
    }),
  });
  assert.deepEqual(result, { started: 0 });
  assert.deepEqual(started, []);
  assert.ok(proposal);
});
