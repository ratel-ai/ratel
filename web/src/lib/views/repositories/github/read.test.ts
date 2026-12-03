import assert from "node:assert/strict";
import { test } from "node:test";
import { readRepositoryAt } from "..";
import { FakeGitHubApp } from "./fake";

const SHA = "c".repeat(40);
const LINK = { fullName: "acme/support-agent", installationId: 77 };

/** A fixture repository: a Python agent with its `ratel.yaml`. */
const fixture = () =>
  new FakeGitHubApp().addRepository(77, {
    id: 4242,
    fullName: "acme/support-agent",
    defaultBranch: "main",
    private: true,
    commits: {
      [SHA]: {
        "ratel.yaml": "name: support\nentry: agent/main.py\n",
        "agent/main.py": "def run():\n    return 'ok'\n",
        "agent/tools/refund.py": "def refund():\n    pass\n",
        "README.md": "# Support agent\n",
      },
    },
  });

test("readRepositoryAt returns the tree and the files of a commit", async () => {
  const snapshot = await readRepositoryAt(LINK, SHA, fixture());

  assert.equal(snapshot.sha, SHA);
  assert.equal(snapshot.truncated, false);
  assert.deepEqual(
    snapshot.tree.map((entry) => `${entry.type} ${entry.path}`),
    [
      "dir agent",
      "file agent/main.py",
      "dir agent/tools",
      "file agent/tools/refund.py",
      "file ratel.yaml",
      "file README.md",
    ],
  );
  assert.equal(await snapshot.readFile("ratel.yaml"), "name: support\nentry: agent/main.py\n");
  assert.equal(await snapshot.readFile("agent/missing.py"), null);
});

test("readRepositoryAt refuses what it cannot pin or reach", async () => {
  await assert.rejects(readRepositoryAt(LINK, "main", fixture()), /full commit sha/);
  await assert.rejects(readRepositoryAt({ ...LINK, installationId: null }, SHA, fixture()), {
    name: "RepositoryNotInstalledError",
  });
  await assert.rejects(readRepositoryAt(LINK, SHA, null), { name: "GitHubAppNotConfiguredError" });
  await assert.rejects(readRepositoryAt(LINK, "d".repeat(40), fixture()), {
    name: "GitHubAppError",
  });
});
