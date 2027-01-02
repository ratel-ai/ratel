import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { type ConsoleHookAnswer, installConsoleHooks } from "@/lib/contracts/console-hooks";
import { answerRefusedProject, askForNewProject, newProjectInput, projectUse } from "./new-project";

const FULL = { projectsInUse: 1, projectLimit: 1, atLimit: true };
const ACME = { id: "org_1", slug: "acme", projectUse: FULL };

afterEach(() => installConsoleHooks({})());

function hook(answer: ConsoleHookAnswer) {
  const inputs: unknown[] = [];
  installConsoleHooks({
    beforeCreateProject: (input) => {
      inputs.push(input);
      return answer;
    },
  });
  return inputs;
}

async function ask(organization: Parameters<typeof askForNewProject>[0]): Promise<boolean> {
  let went = false;
  await askForNewProject(organization, () => {
    went = true;
  });
  return went;
}

test("with no hook the console goes on, with or without a known organization", async () => {
  assert.equal(await ask(ACME), true);
  assert.equal(await ask(undefined), true);
});

test("the hook hears each ask, and only handled stops the console", async () => {
  const handled = hook("handled");
  assert.equal(await ask(ACME), false);
  assert.deepEqual(handled, [{ organization: { id: "org_1", slug: "acme" }, ...FULL }]);
  const free = hook("continue");
  const below = { projectsInUse: 0, projectLimit: null, atLimit: false };
  assert.equal(await ask({ ...ACME, projectUse: below }), true);
  assert.equal(free.length, 1);
});

test("a refusal that follows an ask the hook let through does not run the hook again", async () => {
  const inputs = hook("continue");
  const input = newProjectInput(ACME, FULL);
  await ask(ACME);
  assert.equal(await answerRefusedProject(input), "continue");
  assert.equal(inputs.length, 1);
  // The next refusal is another ask: a link to /onboarding.
  await answerRefusedProject(input);
  assert.equal(inputs.length, 2);
  // So is one of another organization, and one long after.
  await ask(ACME);
  await answerRefusedProject({ ...input, organization: { id: "org_2", slug: "beta" } });
  assert.equal(inputs.length, 4);
  await ask(ACME);
  await answerRefusedProject(input, Date.now() + 60_000);
  assert.equal(inputs.length, 6);
});

test("no limit crosses to the browser as null", () => {
  const capacity = { used: 3, plan: "oss", hasDemoProject: false, atCap: false };
  assert.equal(projectUse({ ...capacity, limit: Number.POSITIVE_INFINITY }).projectLimit, null);
  assert.equal(projectUse({ ...capacity, limit: 5 }).projectLimit, 5);
});
