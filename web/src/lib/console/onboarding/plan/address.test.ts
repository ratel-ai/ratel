import assert from "node:assert/strict";
import { test } from "node:test";
import { ONBOARDING_STEPS } from "@/lib/console/onboarding/flow/steps";
import { stepAddress } from "./address";
import { CORE_WORDS } from "./core";
import type { SetupStep } from "./setup";

const IDS = { projectId: "p-1", organizationSlug: "acme" };
const front = (...covers: string[]) => ({
  front: {
    id: "x",
    role: "step",
    state: "todo",
    words: CORE_WORDS.traces,
    covers,
    edition: false,
  } satisfies SetupStep,
});
const at = (query: Record<string, string>, setup: Parameters<typeof stepAddress>[2] = null) =>
  stepAddress(query, IDS, setup);

test("an old address leads to the page that does the step", () => {
  assert.deepEqual(Object.fromEntries(ONBOARDING_STEPS.map((step) => [step, at({ step })])), {
    name: "/project/p-1",
    sample: "/project/p-1",
    traces: "/project/p-1",
    backfill: "/project/p-1/health",
    dashboards: "/project/p-1/dashboards",
    alert: "/project/p-1/alerts",
    scorer: "/project/p-1/scorers",
    slack: "/org/acme/settings/slack",
    github: "/project/p-1/settings/repositories",
    sandbox: "/project/p-1/sandboxes",
    evals: "/project/p-1/evals",
  });
  assert.equal(at({}), "/project/p-1");
  assert.equal(at({ step: "ready" }), "/project/p-1");
  assert.equal(at({ step: "//evil.example" }), "/project/p-1");
});

test("while the setup asks for the step, the address leads to its card", () => {
  assert.equal(at({ step: "github" }, front("github")), "/project/p-1");
  assert.equal(at({ step: "scorer" }, front("alert", "scorer")), "/project/p-1");
  assert.equal(at({ step: "backfill" }, front("traces")), "/project/p-1?import=runs");
});

test("what an install adds to its way back goes with it, and nothing else", () => {
  assert.equal(
    at({ step: "github", installed: "42", other: "x" }, front("github")),
    "/project/p-1?installed=42",
  );
  assert.equal(
    at({ step: "slack", slack: "connected" }),
    "/org/acme/settings/slack?slack=connected",
  );
});
