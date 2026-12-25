import assert from "node:assert/strict";
import { test } from "node:test";
import { changePiiSettings, type PiiActionDeps } from "@/lib/ingest/pii/actions";
import type { PiiSettings } from "@/lib/ingest/pii/settings";

const CHOICE: PiiSettings = {
  enabled: true,
  preset: "standard",
  overrides: { CITY: false },
  maskStyle: "hashed",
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
  const many = Array.from({ length: 51 }, (_, index) => ({
    kind: "terms",
    label: `RULE_${index}`,
    values: [`word${index}`],
  }));
  const invalid: [unknown, RegExp][] = [
    [{ ...CHOICE, preset: "paranoid" }, /invalid/],
    [{ ...CHOICE, overrides: { NOT_A_TYPE: false } }, /"NOT_A_TYPE" is not a PII type/],
    [{ ...CHOICE, rules: [{ kind: "patterns", label: "X", values: ["rtl_[0-9"] }] }, /pattern/],
    [{ ...CHOICE, rules: many }, /50/],
    [{ ...CHOICE, maskStyle: "partial" }, /invalid/],
    [{ ...CHOICE, extra: true }, /invalid/],
  ];
  for (const [choice, error] of invalid) {
    const { deps, saved, observed } = setup();
    const result = await changePiiSettings("p", choice as PiiSettings, deps);
    assert.ok(
      !result.ok && error.test(result.error),
      `${String(error)}: ${JSON.stringify(result)}`,
    );
    assert.deepEqual(saved, []);
    assert.deepEqual(observed, []);
  }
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
