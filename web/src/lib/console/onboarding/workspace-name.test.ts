import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultWorkspaceName, workspaceNameAsked } from "./workspace-name";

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

test("a proposal with a missing name becomes the person's first name, else My workspace", async () => {
  for (const broken of [
    "'s workspace",
    "’s workspace",
    "  ",
    "undefined's workspace",
    "null’s workspace",
  ]) {
    const ask = (personName: string) =>
      workspaceNameAsked({
        ownProjects: 0,
        role: "admin",
        proposal: proposal(broken).read,
        personName,
      });
    assert.equal(await ask("Riccardo Rossi"), "Riccardo’s workspace", broken);
    assert.equal(await ask("  "), "My workspace", broken);
  }
});

test("a whole proposal, a custom name the edition keeps, is never changed", async () => {
  const ask = (value: string | null) =>
    workspaceNameAsked({
      ownProjects: 0,
      role: "admin",
      proposal: proposal(value).read,
      personName: "Riccardo",
    });
  assert.equal(await ask("Northwind"), "Northwind");
  assert.equal(await ask("Riccardo’s workspace"), "Riccardo’s workspace");
  assert.equal(await ask(null), null);
});

test("the default name is the first name, upper case, or My workspace", () => {
  assert.equal(defaultWorkspaceName("Riccardo Rossi"), "Riccardo’s workspace");
  assert.equal(defaultWorkspaceName("riccardo"), "Riccardo’s workspace");
  assert.equal(defaultWorkspaceName(null), "My workspace");
  assert.equal(defaultWorkspaceName(""), "My workspace");
});
