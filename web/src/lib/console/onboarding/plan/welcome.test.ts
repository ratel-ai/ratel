import assert from "node:assert/strict";
import { test } from "node:test";
import type { OnboardingPlanPort } from "@/lib/contracts/onboarding-plan";
import { checkWelcomeFields, keepWelcomeFields } from "./welcome";

const WHO = { organization: { id: "o1", name: "Acme", slug: "acme" }, externalId: "ana" };

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries({
    name: "support",
    organizationId: "o1",
    ...fields,
  })) {
    data.set(name, value);
  }
  return data;
}

test("an edition checks its own fields, and refuses the project with a message", async () => {
  const port: OnboardingPlanPort = {
    checkWelcome: async ({ values, externalId }) => {
      assert.deepEqual(values, { role: "" });
      assert.equal(externalId, "ana");
      return values.role ? { ok: true } : { ok: false, error: "Say who you are." };
    },
  };
  const checked = await checkWelcomeFields(port, WHO, form({ role: "", $ACTION_KEY: "k" }));
  assert.deepEqual(checked, { ok: false, error: "Say who you are." });
  assert.deepEqual(await checkWelcomeFields(undefined, WHO, form({})), { ok: true });
});

test("an edition keeps what its fields hold once the project is made", async () => {
  const kept: unknown[] = [];
  const port: OnboardingPlanPort = {
    projectCreated: async ({ values, project }) => {
      kept.push([project.id, values]);
    },
  };
  await keepWelcomeFields(port, WHO, form({ role: "engineer" }), { id: "p1", name: "support" });
  assert.deepEqual(kept, [["p1", { role: "engineer" }]]);
});

test("an edition that fails stops no person", async () => {
  const fail = async () => {
    throw new Error("no database");
  };
  const port: OnboardingPlanPort = { checkWelcome: fail, projectCreated: fail };
  assert.deepEqual(await checkWelcomeFields(port, WHO, form({})), { ok: true });
  await keepWelcomeFields(port, WHO, form({}), { id: "p1", name: "support" });
});

test("an edition that does not answer holds nobody", { timeout: 10_000 }, async () => {
  const never = () => new Promise<never>(() => {});
  const port: OnboardingPlanPort = { checkWelcome: never, projectCreated: never };
  const [checked] = await Promise.all([
    checkWelcomeFields(port, WHO, form({})),
    keepWelcomeFields(port, WHO, form({}), { id: "p1", name: "support" }),
  ]);
  assert.deepEqual(checked, { ok: true });
});
