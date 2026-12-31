import assert from "node:assert/strict";
import { test } from "node:test";
import { type OnboardingReadDeps, readOnboardingFlow } from "./readers";

const PROJECT = { id: "p-1", organizationId: "o-1" };

/** A brand-new project: nothing set up, every switch on, an edition that imports runs. */
function fresh(overrides: Partial<OnboardingReadDeps> = {}): OnboardingReadDeps {
  return {
    switchOn: async () => true,
    linkedRepositories: async () => 0,
    codeAgents: async () => 0,
    detecting: async () => false,
    slackInstalled: async () => false,
    githubReady: async () => true,
    slackReady: async () => true,
    firstData: async () => false,
    backfill: async () => "todo",
    sampleCard: async () => "open",
    scorers: async () => 0,
    alerts: async () => 0,
    dashboards: async () => 0,
    sandboxVersionStatuses: async () => [],
    experimentStates: async () => [],
    skipped: async () => [],
    ...overrides,
  };
}

test("a new project has its steps in the order of the plan, then the ones that no card has", async () => {
  const flow = await readOnboardingFlow(PROJECT, fresh());
  assert.deepEqual(
    flow.steps.map(({ id, state }) => [id, state]),
    [
      ["name", "done"],
      ["github", "todo"],
      ["traces", "todo"],
      ["dashboards", "todo"],
      ["alert", "todo"],
      ["scorer", "todo"],
      ["sample", "done"],
      ["backfill", "todo"],
      ["slack", "todo"],
      ["sandbox", "todo"],
      ["evals", "todo"],
    ],
  );
  assert.equal(flow.next, "github");
});

test("sample: read for the project's organization; hidden with no card, done with one", async () => {
  const asked: string[] = [];
  const done = await readOnboardingFlow(
    PROJECT,
    fresh({
      sampleCard: async (organizationId) => {
        asked.push(organizationId);
        return "decided";
      },
    }),
  );
  assert.deepEqual(asked, ["o-1"]);
  assert.equal(done.steps.find((step) => step.id === "sample")?.state, "done");
  const hidden = await readOnboardingFlow(PROJECT, fresh({ sampleCard: async () => null }));
  assert.equal(
    hidden.steps.some((step) => step.id === "sample"),
    false,
  );
});

test("each step reads its own data", async () => {
  const flow = await readOnboardingFlow(
    PROJECT,
    fresh({
      linkedRepositories: async () => 1,
      detecting: async () => true,
      slackInstalled: async (organizationId) => organizationId === "o-1",
      firstData: async () => true,
      backfill: async () => "running",
      sampleCard: async () => "decided",
      scorers: async () => 1,
      alerts: async () => 2,
      dashboards: async () => 1,
      sandboxVersionStatuses: async () => ["ready"],
      experimentStates: async () => ["running"],
    }),
  );
  assert.deepEqual(
    flow.steps.map(({ id, state }) => [id, state]),
    [
      ["name", "done"],
      ["github", "running"],
      ["traces", "done"],
      ["dashboards", "done"],
      ["alert", "done"],
      ["scorer", "done"],
      ["sample", "done"],
      ["backfill", "running"],
      ["slack", "done"],
      ["sandbox", "done"],
      ["evals", "running"],
    ],
  );
  assert.equal(flow.next, null);
});

test("sandbox and evals are hidden with evals off; github shows for every project", async () => {
  const asked: string[] = [];
  const flow = await readOnboardingFlow(
    PROJECT,
    fresh({
      switchOn: async (flag, subject) => {
        asked.push(`${flag}:${subject.organizationId}/${subject.projectId}`);
        return false;
      },
      sandboxVersionStatuses: async () => assert.fail("a hidden step reads nothing"),
      experimentStates: async () => assert.fail("a hidden step reads nothing"),
    }),
  );
  assert.deepEqual(asked, ["evals:o-1/p-1"]);
  assert.deepEqual(
    flow.steps.map((step) => step.id),
    ["name", "github", "traces", "dashboards", "alert", "scorer", "sample", "backfill", "slack"],
  );
});

test("backfill is hidden without the edition's port, or when it answers null", async () => {
  const { backfill: _absent, ...open } = fresh();
  for (const deps of [open, fresh({ backfill: async () => null })]) {
    const flow = await readOnboardingFlow(PROJECT, deps);
    assert.equal(
      flow.steps.some((step) => step.id === "backfill"),
      false,
    );
  }
});

test("a stored skip shows as skipped; an unknown stored step is ignored", async () => {
  const flow = await readOnboardingFlow(
    PROJECT,
    fresh({ skipped: async () => ["traces", "backfill", "retired-step"] }),
  );
  const skipped = flow.steps.filter(({ state }) => state === "skipped");
  assert.deepEqual(
    skipped.map(({ id }) => id),
    ["traces", "backfill"],
  );
  assert.equal(flow.next, "github");
});

test("GitHub and Slack are hidden where this install cannot do them in the flow", async () => {
  const flow = await readOnboardingFlow(
    PROJECT,
    fresh({ githubReady: async () => false, slackReady: async () => false }),
  );
  const ids = flow.steps.map((step) => step.id);
  assert.equal(ids.includes("github"), false, "no GitHub App: the step would lead out of the flow");
  assert.equal(ids.includes("slack"), false, "no Slack app: the same");
});

test("a repository linked or a Slack connected before stays shown, whatever the install says now", async () => {
  const flow = await readOnboardingFlow(
    PROJECT,
    fresh({
      linkedRepositories: async () => 1,
      slackInstalled: async () => true,
      githubReady: async () => false,
      slackReady: async () => false,
    }),
  );
  const state = Object.fromEntries(flow.steps.map((step) => [step.id, step.state]));
  assert.equal(state.github, "done");
  assert.equal(state.slack, "done");
});
