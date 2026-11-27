import assert from "node:assert/strict";
import { test } from "node:test";
import {
  changeProjectProfile,
  type ProfileActionDeps,
  parseProfileOverride,
} from "@/lib/readings/trace-signals/profile-actions";

const SET = { watch: "agent_host", content: "none_by_design" };

test("a member, a stranger, the flag off and a support session change nothing; an admin does", async () => {
  const refused: [Partial<ProfileActionDeps>, RegExp][] = [
    [scope("member"), /^Only organization admins/],
    [scope(null), /^Only organization admins/],
    [{ findProjectScope: async () => null }, /^Only organization admins/],
    [{ enabled: async () => false }, /^Project profiles are off for this project\.$/],
    [{ isRestricted: async () => true }, /^A support session/],
  ];
  for (const [over, error] of refused) {
    const { deps, saved, observed } = setup(over);
    const result = await changeProjectProfile("p", SET, deps);
    assert.ok(!result.ok && error.test(result.error), String(error));
    assert.deepEqual(saved, []);
    assert.deepEqual(observed, []);
  }
  const { deps, saved, observed } = setup();
  assert.deepEqual(await changeProjectProfile("p", SET, deps), { ok: true, override: SET });
  assert.deepEqual(saved, [["p", SET]]);
  assert.deepEqual(observed, [{ project_id: "p", organization_id: "o", field: "project_profile" }]);
});

test("both axes unset clears the override; a junk axis is refused before a write", async () => {
  const { deps, saved } = setup();
  assert.deepEqual(await changeProjectProfile("p", { watch: null, content: null }, deps), {
    ok: true,
    override: { watch: null, content: null },
  });
  assert.deepEqual(await changeProjectProfile("p", {}, deps), {
    ok: true,
    override: { watch: null, content: null },
  });
  const junk = await changeProjectProfile("p", { watch: "robot", content: null }, deps);
  assert.ok(!junk.ok && /who we watch/.test(junk.error));
  const junkContent = await changeProjectProfile("p", { watch: null, content: 3 }, deps);
  assert.ok(!junkContent.ok && /what content exists/.test(junkContent.error));
  assert.equal((await changeProjectProfile("p", "agent_host", deps)).ok, false);
  assert.equal(saved.length, 2);
});

test("parseProfileOverride reads empty strings as follow the detection", () => {
  assert.deepEqual(parseProfileOverride({ watch: "", content: "structure_only" }), {
    ok: true,
    override: { watch: null, content: "structure_only" },
  });
});

function scope(role: string | null): Partial<ProfileActionDeps> {
  return {
    findProjectScope: async (id) => ({ project: { id }, organization: { id: "o" }, role }),
  };
}

function setup(over: Partial<ProfileActionDeps> = {}) {
  const saved: unknown[] = [];
  const observed: unknown[] = [];
  const deps = {
    ...scope("admin"),
    enabled: async () => true,
    isRestricted: async () => false,
    save: async (...args: unknown[]) => {
      saved.push(args);
    },
    observe: async (fields: unknown) => {
      observed.push(fields);
    },
    ...over,
  } as ProfileActionDeps;
  return { deps, saved, observed };
}
