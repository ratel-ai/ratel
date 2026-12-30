import assert from "node:assert/strict";
import { test } from "node:test";
import { assembleOperations } from "@/lib/mcp/operations";
import { EVALS_SETUP_GUIDE } from "@/lib/views/evals/setup-guide";
import {
  AGENT_INTRO,
  CONNECT_COMMAND,
  ONBOARDING_SETUP_GUIDE,
  STEP_GUIDANCE,
  stepHref,
} from "./guidance";
import { ONBOARDING_STEPS } from "./steps";

const ALL_TOOLS = new Set([
  "whoami",
  ...assembleOperations({
    evals: true,
  }).map((operation) => operation.id),
]);

test("every step has guidance, and each names who does it", () => {
  for (const step of ONBOARDING_STEPS) {
    const guidance = STEP_GUIDANCE[step];
    assert.ok(guidance.title.length > 0, step);
    assert.ok(guidance.action.length > 0, step);
    assert.ok(guidance.by === "person" || guidance.by === "agent", step);
  }
});

test("the tools a step names exist", () => {
  for (const step of ONBOARDING_STEPS) {
    for (const tool of STEP_GUIDANCE[step].tools ?? []) {
      assert.ok(ALL_TOOLS.has(tool), `${step} names ${tool}, which is no tool`);
    }
  }
});

test("the steps of the evals setup guide that a step names are the ones it describes", () => {
  const titleOf = (n: string | undefined) =>
    new RegExp(`^## ${n}\\. (.*)$`, "m").exec(EVALS_SETUP_GUIDE)?.[1];
  const range = (step: "sandbox" | "evals") => {
    const [, first, last] =
      /steps (\d+) to (\d+) of evals_setup_guide/.exec(STEP_GUIDANCE[step].action) ?? [];
    return [titleOf(first), titleOf(last)];
  };
  assert.deepEqual(range("sandbox"), ["Lift the agent out of its app", "Run `ratel push`"]);
  assert.deepEqual(range("evals"), ["Build a dataset from recent traces", "Pin the baseline"]);
});

test("the tools the setup guide names exist", () => {
  const named = [...ONBOARDING_SETUP_GUIDE.matchAll(/`([a-z]+_[a-z_]+)`/g)].map(([, id]) => id);
  assert.ok(named.length > 3);
  for (const tool of named) assert.ok(ALL_TOOLS.has(tool), `the guide names ${tool}`);
});

test("traces: the agent runs ratel connect; a key never passes through MCP", () => {
  assert.equal(CONNECT_COMMAND, "npx @ratel-ai/cli connect");
  assert.equal(STEP_GUIDANCE.traces.by, "agent");
  assert.equal(STEP_GUIDANCE.traces.command, CONNECT_COMMAND);
  assert.match(ONBOARDING_SETUP_GUIDE, /npx @ratel-ai\/cli connect/);
});

test("github and slack are a person's steps: they need a browser consent", () => {
  assert.equal(STEP_GUIDANCE.github.by, "person");
  assert.equal(STEP_GUIDANCE.slack.by, "person");
});

test("each step links its console page; slack is the organization's", () => {
  const ids = { projectId: "p-1", organizationSlug: "acme" };
  assert.equal(stepHref("github", ids), "/project/p-1/settings/repositories");
  assert.equal(stepHref("slack", ids), "/org/acme/settings/slack");
  assert.equal(stepHref("traces", ids), "/project/p-1/traces");
  assert.equal(stepHref("scorer", ids), "/project/p-1/scorers");
  assert.equal(stepHref("alert", ids), "/project/p-1/alerts");
  assert.equal(stepHref("dashboards", ids), "/project/p-1/dashboards");
  assert.equal(stepHref("sandbox", ids), "/project/p-1/sandboxes");
  assert.equal(stepHref("evals", ids), "/project/p-1/evals");
  assert.equal(stepHref("name", ids), "/onboarding?organization=acme");
});

test("the sample is a person's step of the flow: it has no page in the project", () => {
  assert.equal(STEP_GUIDANCE.sample.by, "person");
  assert.equal(STEP_GUIDANCE.sample.tools, undefined);
  assert.equal(
    stepHref("sample", { projectId: "p-1", organizationSlug: "acme" }),
    "/onboarding/p-1?step=sample",
  );
});

test("the agent introduces itself in one sentence", () => {
  assert.equal((AGENT_INTRO.match(/[.!?]/g) ?? []).length, 1);
  assert.ok(AGENT_INTRO.split(" ").length <= 13, AGENT_INTRO);
});

test("a step's title is at most five words", () => {
  for (const step of ONBOARDING_STEPS) {
    assert.ok(STEP_GUIDANCE[step].title.split(" ").length <= 5, STEP_GUIDANCE[step].title);
  }
});
