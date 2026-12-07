import assert from "node:assert/strict";
import { test } from "node:test";
import { changePiiSettings, type PiiActionDeps } from "@/lib/ingest/pii/actions";
import type { PiiSettings } from "@/lib/ingest/pii/settings";

const CHOICE: PiiSettings = {
  enabled: true,
  preset: "standard",
  overrides: { CITY: false },
  maskStyle: "label",
  rules: [{ kind: "fields", label: "POLICY_NUMBER", values: ["policy_number"] }],
};

test("a member, a stranger and a support session change nothing; an admin does", async () => {
  const refused: [Partial<PiiActionDeps>, RegExp][] = [
    [scope("member"), /^Only organization admins/],
    [scope(null), /^Only organization admins/],
    [{ findProjectScope: async () => null }, /^Only organization admins/],
    [{ isRestricted: async () => true }, /^A support session/],
    [{ available: async () => false }, /^PII Redaction is not available/],
  ];
  for (const [over, error] of refused) {
    const { deps, saved, observed } = setup(over);
    const result = await changePiiSettings("p", CHOICE, deps);
    assert.ok(!result.ok && error.test(result.error), String(error));
    assert.deepEqual(saved, []);
    assert.deepEqual(observed, []);
  }
  const { deps, saved, observed } = setup();
  assert.deepEqual(await changePiiSettings("p", CHOICE, deps), { ok: true, settings: CHOICE });
  assert.deepEqual(saved, [["p", CHOICE, "user_1"]]);
  assert.deepEqual(observed, [
    {
      project_id: "p",
      organization_id: "o",
      external_id: "user_1",
      field: "pii_redaction",
      enabled: true,
    },
  ]);
});

test("a choice that is not valid is not saved", async () => {
  const { deps, saved } = setup();
  const result = await changePiiSettings("p", { ...CHOICE, preset: "paranoid" }, deps);
  assert.equal(result.ok, false);
  assert.deepEqual(saved, []);
});

function scope(role: string | null): Partial<PiiActionDeps> {
  return {
    findProjectScope: async (id) => ({
      project: { id },
      organization: { id: "o" },
      user: { externalId: "user_1" },
      role,
    }),
  };
}

function setup(over: Partial<PiiActionDeps> = {}) {
  const saved: unknown[] = [];
  const observed: unknown[] = [];
  const deps = {
    ...scope("admin"),
    isRestricted: async () => false,
    available: async () => true,
    save: async (...args: unknown[]) => {
      saved.push(args);
    },
    observe: async (fields: unknown) => {
      observed.push(fields);
    },
    ...over,
  } as PiiActionDeps;
  return { deps, saved, observed };
}
