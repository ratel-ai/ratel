import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { FakeGitHubApp } from "./fake";
import { createOctokitGitHubApp } from "./octokit";
import type { GitHubApp } from "./port";

/**
 * One contract for every {@link GitHubApp}: the in-memory fake always, and GitHub itself when a
 * test App is set (GITHUB_TEST_APP_ID, GITHUB_TEST_APP_PRIVATE_KEY, GITHUB_TEST_INSTALLATION_ID,
 * GITHUB_TEST_REPOSITORY, GITHUB_TEST_SHA, GITHUB_TEST_FILE; GITHUB_TEST_BASE_SHA for the
 * comparison). Against GitHub the contract only reads.
 */
type Fixture = {
  installationId: number;
  fullName: string;
  sha: string;
  baseSha?: string;
  file: { path: string; content?: string };
  /** Also check the calls that write (the fake only). */
  writes: boolean;
};

const HEAD = "a".repeat(40);
const BASE = "b".repeat(40);

function fakeSubject(): { app: GitHubApp; fixture: Fixture } {
  const app = new FakeGitHubApp().addRepository(77, {
    id: 4242,
    fullName: "acme/support-agent",
    defaultBranch: "main",
    private: true,
    branches: { main: HEAD },
    tags: { "v1.0.0": HEAD },
    commits: {
      [BASE]: { "ratel.yaml": "name: support\n", "agent/main.py": "import os\nprint('v1')\n" },
      [HEAD]: { "ratel.yaml": "name: support\n", "agent/main.py": "import os\nprint('v2')\n" },
    },
  });
  return {
    app,
    fixture: {
      installationId: 77,
      fullName: "acme/support-agent",
      sha: HEAD,
      baseSha: BASE,
      file: { path: "agent/main.py", content: "import os\nprint('v2')\n" },
      writes: true,
    },
  };
}

function liveSubject(): { app: GitHubApp; fixture: Fixture } | null {
  const env = process.env;
  const required = [
    "GITHUB_TEST_APP_ID",
    "GITHUB_TEST_APP_PRIVATE_KEY",
    "GITHUB_TEST_INSTALLATION_ID",
    "GITHUB_TEST_REPOSITORY",
    "GITHUB_TEST_SHA",
    "GITHUB_TEST_FILE",
  ];
  if (required.some((name) => !env[name])) return null;
  return {
    app: createOctokitGitHubApp({
      appId: env.GITHUB_TEST_APP_ID as string,
      privateKey: env.GITHUB_TEST_APP_PRIVATE_KEY as string,
    }),
    fixture: {
      installationId: Number(env.GITHUB_TEST_INSTALLATION_ID),
      fullName: env.GITHUB_TEST_REPOSITORY as string,
      sha: env.GITHUB_TEST_SHA as string,
      baseSha: env.GITHUB_TEST_BASE_SHA,
      file: { path: env.GITHUB_TEST_FILE as string },
      writes: false,
    },
  };
}

const subjects: Array<[string, () => { app: GitHubApp; fixture: Fixture } | null]> = [
  ["fake", fakeSubject],
  ["GitHub (test App)", liveSubject],
];

for (const [name, make] of subjects) {
  const subject = make();
  describe(`GitHubApp contract: ${name}`, { skip: subject ? false : "no test App env" }, () => {
    if (!subject) return;
    const { app, fixture } = subject;
    const repository = { installationId: fixture.installationId, fullName: fixture.fullName };

    test("mints an installation token that is not expired and prints as redacted", async () => {
      const token = await app.installationToken(fixture.installationId);
      assert.ok(token.expiresAt.getTime() > Date.now());
      assert.ok(token.reveal().length > 0);
      assert.equal(String(token), "[redacted]");
      assert.equal(JSON.stringify({ token }), '{"token":"[redacted]"}');
    });

    test("lists the repositories of the installation with their default branch", async () => {
      const repositories = await app.listInstallationRepositories(fixture.installationId);
      const found = repositories.find((candidate) => candidate.fullName === fixture.fullName);
      assert.ok(found, `${fixture.fullName} is listed`);
      assert.ok(found.id > 0);
      assert.ok(found.defaultBranch.length > 0);
    });

    test("reads the head commit of the default branch as a full sha", async () => {
      const repositories = await app.listInstallationRepositories(fixture.installationId);
      const found = repositories.find((candidate) => candidate.fullName === fixture.fullName);
      assert.ok(found);
      assert.match(await app.branchHead(repository, found.defaultBranch), /^[0-9a-f]{40}$/);
      await assert.rejects(app.branchHead(repository, "no-such-branch-here"));
    });

    test("reads the tree at a commit", async () => {
      const tree = await app.readTree(repository, fixture.sha);
      assert.equal(tree.sha, fixture.sha);
      const file = tree.entries.find((entry) => entry.path === fixture.file.path);
      assert.equal(file?.type, "file");
      const parent = fixture.file.path.split("/").slice(0, -1).join("/");
      if (parent) assert.equal(tree.entries.find((entry) => entry.path === parent)?.type, "dir");
    });

    test("reads a file at a commit, and null for a path the commit lacks", async () => {
      const content = await app.readFile(repository, fixture.sha, fixture.file.path);
      assert.equal(typeof content, "string");
      if (fixture.file.content !== undefined) assert.equal(content, fixture.file.content);
      assert.equal(await app.readFile(repository, fixture.sha, "no/such/file.txt"), null);
    });

    test("downloads the commit as a gzipped tarball", async () => {
      const bytes = await app.downloadTarball(repository, fixture.sha);
      assert.deepEqual([bytes[0], bytes[1]], [0x1f, 0x8b]);
    });

    test("the tarball is a tar of the commit's files under one top folder", async () => {
      const bytes = await app.downloadTarball(repository, fixture.sha);
      const list = spawnSync("tar", ["-tzf", "-"], { input: bytes, encoding: "utf8" });
      assert.equal(list.status, 0, list.stderr);
      const entries = list.stdout.split("\n").filter(Boolean);
      const tops = new Set(entries.map((entry) => entry.split("/")[0]));
      assert.equal(tops.size, 1, `one top folder: ${[...tops].join(", ")}`);
      const path = `${[...tops][0]}/${fixture.file.path}`;
      assert.ok(entries.includes(path), `${path} is in the tarball`);
      if (fixture.file.content !== undefined) {
        const file = spawnSync("tar", ["-xzOf", "-", path], { input: bytes, encoding: "utf8" });
        assert.equal(file.stdout, fixture.file.content);
      }
    });

    test("compares two commits", { skip: fixture.baseSha ? false : "no base sha" }, async () => {
      const comparison = await app.compareCommits(
        repository,
        fixture.baseSha as string,
        fixture.sha,
      );
      assert.equal(comparison.head, fixture.sha);
      if (fixture.writes) {
        assert.deepEqual(comparison.files, [
          {
            path: "agent/main.py",
            status: "modified",
            patch: "@@ -1,2 +1,2 @@\n import os\n-print('v1')\n+print('v2')",
          },
        ]);
      }
    });

    test("lists the tags with the full sha of the commit each points to", async () => {
      const tags = await app.listTags(repository);
      for (const tag of tags) {
        assert.ok(tag.name.length > 0);
        assert.match(tag.sha, /^[0-9a-f]{40}$/);
      }
      if (fixture.writes) assert.deepEqual(tags, [{ name: "v1.0.0", sha: HEAD }]);
    });

    test("reads the full sha of a commit from its short sha, and null for an unknown one", async () => {
      assert.equal(await app.commitOf(repository, fixture.sha.slice(0, 7)), fixture.sha);
      assert.equal(await app.commitOf(repository, fixture.sha), fixture.sha);
      assert.equal(await app.commitOf(repository, "0".repeat(40)), null);
    });

    test("refuses a repository the installation does not have", async () => {
      await assert.rejects(
        app.readTree({ ...repository, fullName: "someone-else/private" }, fixture.sha),
        { name: "GitHubAppError" },
      );
    });

    describe("writes", { skip: fixture.writes ? false : "reads only" }, () => {
      test("upserts one comment per marker", async () => {
        const first = await app.upsertIssueComment(repository, 12, "before-after", "v1");
        const second = await app.upsertIssueComment(repository, 12, "before-after", "v2");
        const other = await app.upsertIssueComment(repository, 12, "other", "x");
        assert.equal(second.id, first.id);
        assert.notEqual(other.id, first.id);
      });

      test("sets a repository secret and opens a pull request", async () => {
        await app.putRepositorySecret(repository, "RATEL_API_KEY", "value");
        const pullRequest = await app.createPullRequest(repository, {
          title: "Add ratel.yaml",
          body: "",
          head: "ratel/setup",
          base: "main",
        });
        assert.ok(pullRequest.number > 0);
        assert.match(pullRequest.url, /\/pull\/\d+$/);
        assert.deepEqual(await app.findOpenPullRequest(repository, "ratel/setup"), pullRequest);
        assert.equal(await app.findOpenPullRequest(repository, "ratel/other"), null);
      });

      test("writes a ratel/ branch on a base commit, and refuses any other branch", async () => {
        const files = { ".github/workflows/ratel.yml": "name: Ratel\n" };
        const input = {
          branch: "ratel/setup",
          baseSha: fixture.sha,
          force: false,
          message: "Add",
          files,
        };
        const { sha } = await app.writeBranch(repository, input);
        assert.equal(await app.branchHead(repository, "ratel/setup"), sha);
        assert.equal(
          await app.readFile(repository, sha, ".github/workflows/ratel.yml"),
          files[".github/workflows/ratel.yml"],
        );
        assert.equal(await app.readFile(repository, sha, fixture.file.path), fixture.file.content);
        await assert.rejects(app.writeBranch(repository, { ...input, branch: "main" }), {
          name: "GitHubAppError",
        });
        // Not a fast-forward of the branch: refused unless forced.
        await assert.rejects(app.writeBranch(repository, input), { name: "GitHubAppError" });
        const next = await app.writeBranch(repository, {
          ...input,
          baseSha: sha,
          files: { ".github/workflows/ratel.yml": null },
        });
        assert.equal(await app.readFile(repository, next.sha, ".github/workflows/ratel.yml"), null);
        assert.ok((await app.writeBranch(repository, { ...input, force: true })).sha);
      });
    });
  });
}
