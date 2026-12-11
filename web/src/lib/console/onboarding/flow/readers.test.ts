import assert from "node:assert/strict";
import { test } from "node:test";
import { type OnboardingReadDeps, readNamingFlow, readOnboardingFlow } from "./readers";

const PROJECT = { id: "p-1", organizationId: "o-1" };

/** A brand-new project: nothing set up, every switch on, an edition that imports runs. */
function fresh(overrides: Partial<OnboardingReadDeps> = {}): OnboardingReadDeps {
  return {
    switchOn: async () => true,
    linkedRepositories: async () => 0,
    codeAgents: async () => 0,
    detecting: async () => false,
    slackInstalled: async () => false,
    firstData: async () => false,
    backfill: async () => "todo",
    scorers: async () => 0,
    alerts: async () => 0,
    dashboards: async () => 0,
    sandboxVersionStatuses: async () => [],
    experimentStates: async () => [],
    skipped: async () => [],
    ...overrides,
  };
}

test("a new project has its name and every other step to do; next is github", async () => {
  const flow = await readOnboardingFlow(PROJECT, fresh());
  assert.deepEqual(
    flow.steps.map(({ id, state }) => [id, state]),
    [
      ["name", "done"],
      ["github", "todo"],
      ["slack", "todo"],
      ["traces", "todo"],
      ["backfill", "todo"],
      ["scorer", "todo"],
      ["alert", "todo"],
      ["dashboards", "todo"],
      ["sandbox", "todo"],
      ["evals", "todo"],
    ],
  );
  assert.equal(flow.next, "github");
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
      ["slack", "done"],
      ["traces", "done"],
      ["backfill", "running"],
      ["scorer", "done"],
      ["alert", "done"],
      ["dashboards", "done"],
      ["sandbox", "done"],
      ["evals", "running"],
    ],
  );
  assert.equal(flow.next, null);
});

test("github is hidden with githubRepositories off, sandbox and evals with evals off", async () => {
  const asked: string[] = [];
  const flow = await readOnboardingFlow(
    PROJECT,
    fresh({
      switchOn: async (flag, subject) => {
        asked.push(`${flag}:${subject.organizationId}/${subject.projectId}`);
        return false;
      },
      linkedRepositories: async () => assert.fail("a hidden step reads nothing"),
      sandboxVersionStatuses: async () => assert.fail("a hidden step reads nothing"),
      experimentStates: async () => assert.fail("a hidden step reads nothing"),
    }),
  );
  assert.deepEqual(asked.sort(), ["evals:o-1/p-1", "githubRepositories:o-1/p-1"]);
  assert.deepEqual(
    flow.steps.map((step) => step.id),
    ["name", "slack", "traces", "backfill", "scorer", "alert", "dashboards"],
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
    fresh({ skipped: async () => ["github", "slack", "retired-step"] }),
  );
  assert.equal(flow.steps[1]?.state, "skipped");
  assert.equal(flow.steps[2]?.state, "skipped");
  assert.equal(flow.next, "traces");
});

test("before a project exists, the naming page's flow has every step to do, name next", async () => {
  const subjects: unknown[] = [];
  // A caller that still has the person at hand: it is not passed on.
  const caller = { organizationId: "o-1", actor: "u-1" };
  const flow = await readNamingFlow(
    caller,
    fresh({
      switchOn: async (_flag, subject) => {
        subjects.push(subject);
        return true;
      },
    }),
  );
  assert.deepEqual(
    flow.steps.map(({ id, state }) => [id, state]),
    [
      ["name", "todo"],
      ["github", "todo"],
      ["slack", "todo"],
      ["traces", "todo"],
      ["backfill", "todo"],
      ["scorer", "todo"],
      ["alert", "todo"],
      ["dashboards", "todo"],
      ["sandbox", "todo"],
      ["evals", "todo"],
    ],
  );
  assert.equal(flow.next, "name");
  // As the steps page and the features' own pages decide them, never for the person: a switch on
  // for one person only would count steps here that the project then hides.
  assert.deepEqual(subjects, [{ organizationId: "o-1" }, { organizationId: "o-1" }]);
});

test("the naming page's flow hides what the organization's switches and the edition hide", async () => {
  const flow = await readNamingFlow(
    { organizationId: "o-1" },
    fresh({ switchOn: async () => false, backfill: undefined }),
  );
  assert.deepEqual(
    flow.steps.map(({ id }) => id),
    ["name", "slack", "traces", "scorer", "alert", "dashboards"],
  );
});
