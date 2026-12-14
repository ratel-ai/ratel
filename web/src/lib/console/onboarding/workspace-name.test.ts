import assert from "node:assert/strict";
import { test } from "node:test";
import { workspaceNameAsked } from "./workspace-name";

const proposal = (value: string | null) => {
  const calls: number[] = [];
  const read = async () => {
    calls.push(1);
    return value;
  };
  return { calls, read };
};

test("the workspace's maker, with no project yet, names it with the first project, prefilled", async () => {
  const p = proposal("Northwind");
  assert.equal(
    await workspaceNameAsked({ ownProjects: 0, role: "admin", proposal: p.read }),
    "Northwind",
  );
});

test("a workspace that already has a project, or a member, is never asked, and the edition is not read", async () => {
  const second = proposal("Northwind");
  assert.equal(
    await workspaceNameAsked({ ownProjects: 1, role: "admin", proposal: second.read }),
    null,
  );
  const member = proposal("Northwind");
  assert.equal(
    await workspaceNameAsked({ ownProjects: 0, role: "member", proposal: member.read }),
    null,
  );
  assert.deepEqual([...second.calls, ...member.calls], []);
});

test("no field when the edition proposes none: a name of its own, an invited admin, or no edition", async () => {
  assert.equal(
    await workspaceNameAsked({ ownProjects: 0, role: "admin", proposal: proposal(null).read }),
    null,
  );
  assert.equal(await workspaceNameAsked({ ownProjects: 0, role: "admin" }), null);
});
