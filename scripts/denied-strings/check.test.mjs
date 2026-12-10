// The check from end to end: a real git repository, a real event file, the real command.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const CHECK = fileURLToPath(new URL("./check.mjs", import.meta.url));
const SECRET = "# the private list\nzebracorp\n";
const dirs = [];

after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

test("a clean pull request passes with the tracked list only, when the secret is absent", () => {
  const repo = repoWith({ "docs/a.md": "by zebracorp\n" });
  const run = check(repo, { secret: null });
  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /secret list: absent, skipped/);
  assert.match(run.output, /tracked list: \d+ entr/);
});

test("an empty secret counts as absent: a fork pull request gets an empty value", () => {
  const run = check(repoWith({ "docs/a.md": "fine\n" }), { secret: "" });
  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /secret list: absent, skipped/);
});

test("a denied word in a changed file fails, with the file and the line, without the word", () => {
  const repo = repoWith({ "docs/a.md": "one\ntwo\nby ZebraCorp\n" });
  const run = check(repo);
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /docs\/a\.md:3 matches the secret list, line 2/);
  assert.doesNotMatch(run.output, /zebra/i);
});

test("a denied word in an earlier commit fails, even when a later commit removes it", () => {
  const repo = repoWith({ "docs/a.md": "by zebracorp\n" });
  commit(repo, { "docs/a.md": "by them\n" }, "say it better");
  const run = check(repo);
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /docs\/a\.md:1 matches/);
});

test("a denied word in a commit message fails", () => {
  const run = check(repoWith({ "docs/a.md": "fine\n" }, "fix the zebracorp case"));
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /commit message, line 1 matches the secret list, line 2/);
  assert.doesNotMatch(run.output, /zebra/i);
});

for (const [name, pull, place] of [
  ["the PR title", { title: "fix: the Zebracorp case" }, "PR title"],
  ["the PR body", { body: "## Summary\n\nFor zebracorp.\n" }, "PR body, line 3"],
  ["the head branch name", { head: { ref: "fix/zebracorp-case" } }, "head branch name"],
]) {
  test(`a denied word in ${name} fails, without the word`, () => {
    const run = check(repoWith({ "docs/a.md": "fine\n" }), { pull });
    assert.equal(run.status, 1, run.output);
    assert.ok(run.output.includes(`${place} matches the secret list, line 2`), run.output);
    assert.doesNotMatch(run.output, /zebra/i);
  });
}

test("a pull request with no body passes", () => {
  const run = check(repoWith({ "docs/a.md": "fine\n" }), { pull: { body: null } });
  assert.equal(run.status, 0, run.output);
});

test("an entry of the tracked list fails too, and a path entry shows the path", () => {
  const repo = repoWith({ "private/notes.md": "fine\n" });
  const tracked = join(repo, "..", "tracked.txt");
  writeFileSync(tracked, "[paths]\n^private/\n");
  const run = check(repo, { secret: null, args: ["--tracked", tracked] });
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /the path private\/notes\.md matches the tracked list, line 2/);
});

test("a secret with no entry fails: a broken list must not read as a clean tree", () => {
  const run = check(repoWith({ "docs/a.md": "fine\n" }), { secret: "# only a comment\n" });
  assert.equal(run.status, 2, run.output);
  assert.match(run.output, /secret list has no entry/);
});

test("a broken entry of the secret fails with its line, without its value", () => {
  const run = check(repoWith({ "docs/a.md": "fine\n" }), { secret: "zebra corp\n" });
  assert.equal(run.status, 2, run.output);
  assert.match(run.output, /secret list line 1/);
  assert.doesNotMatch(run.output, /zebra/i);
});

test("a push checks the commits it adds", () => {
  const repo = repoWith({ "docs/a.md": "by zebracorp\n" });
  const event = { before: git(repo, "rev-parse", "HEAD~1"), after: git(repo, "rev-parse", "HEAD") };
  const run = check(repo, { eventName: "push", event });
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /docs\/a\.md:1 matches/);
});

test("a run with no range checks the whole tree", () => {
  const repo = repoWith({ "docs/a.md": "fine\n" });
  commit(repo, { "docs/old.md": "by zebracorp\n" }, "old");
  commit(repo, { "docs/b.md": "fine\n" }, "new");
  const run = check(repo, { eventName: "workflow_dispatch", event: {} });
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /docs\/old\.md:1 matches/);
});

// The tracked list itself (patterns.txt). The private strings are joined here so that this file
// does not hold one.
const FOLDER = "ee";
const EDITION = [FOLDER, "src"].join("/");
const REPOSITORY = ["ratel", "platform"].join("-");

for (const [name, files, place] of [
  [
    "a line of the app that names a path of an edition",
    { "web/src/a.ts": `// see ${EDITION}/src/access\n` },
    /web\/src\/a\.ts:1 matches the tracked list/,
  ],
  [
    "a line of the app that names the manifest of an edition",
    { "web/Dockerfile": `RUN pnpm install --filter ${["@ratel", "ee"].join("/")}...\n` },
    /web\/Dockerfile:1 matches the tracked list/,
  ],
  [
    "a line of the app that names a repository of an edition",
    { "mcp-apps/a.ts": `// the importer lives in ${REPOSITORY}\n` },
    /mcp-apps\/a\.ts:1 matches the tracked list/,
  ],
  [
    "a file in the folder of an edition",
    { [`${FOLDER}/package.json`]: "{}\n" },
    /the path ee\/package\.json matches the tracked list/,
  ],
  [
    "a tracked route stub of an edition",
    { "web/src/app/(ee)/admin/page.tsx": "export {};\n" },
    /the path web\/src\/app\/\(ee\)\/admin\/page\.tsx matches the tracked list/,
  ],
]) {
  test(`the tracked list fails ${name}`, () => {
    const run = check(repoWith(files), { secret: null });
    assert.equal(run.status, 1, run.output);
    assert.match(run.output, place);
  });
}

test("the tracked list allows the default service name and other words that end the same", () => {
  const repo = repoWith({
    "web/src/config-defaults.ts": `serviceName: "${REPOSITORY}",\n`,
    "web/.env.example": `# OTEL_SERVICE_NAME=${REPOSITORY}\n`,
    "web/src/a.ts": `import "./tr${EDITION}/a";\n// thr${EDITION} and coff${FOLDER}/package.json\n`,
  });
  const run = check(repo, { secret: null });
  assert.equal(run.status, 0, run.output);
});

test("the tree of this repository passes the tracked list", () => {
  const repo = fileURLToPath(new URL("../..", import.meta.url));
  const run = check(repo, { secret: null, eventName: "workflow_dispatch", event: {}, eventDir: tmp() });
  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /Reading the whole tree of HEAD/);
});

/** A repository with a base commit and one commit that adds `files`. */
function repoWith(files, message = "add files") {
  const root = mkdtempSync(join(tmpdir(), "denied-strings-"));
  dirs.push(root);
  const repo = join(root, "repo");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  commit(repo, { "README.md": "base\n" }, "base");
  commit(repo, files, message);
  return repo;
}

function commit(repo, files, message) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  git(repo, "add", "-A");
  git(repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", message);
}

/** Runs the command as the workflow does. The default event is a pull request of the last commit. */
function check(
  repo,
  { secret = SECRET, eventName = "pull_request", event, pull = {}, args = [], eventDir = join(repo, "..") } = {},
) {
  const payload = event ?? {
    pull_request: {
      title: "fix: a case",
      body: "A body.",
      ...pull,
      base: { sha: git(repo, "rev-list", "--max-parents=0", "HEAD") },
      head: { ref: "fix/a-case", ...pull.head, sha: git(repo, "rev-parse", "HEAD") },
    },
  };
  const eventPath = join(eventDir, "event.json");
  writeFileSync(eventPath, JSON.stringify(payload));
  const env = { PATH: process.env.PATH, GITHUB_EVENT_NAME: eventName, GITHUB_EVENT_PATH: eventPath };
  if (secret !== null) env.DENIED_STRINGS = secret;
  const run = spawnSync(process.execPath, [CHECK, ...args], { cwd: repo, env, encoding: "utf8" });
  return { status: run.status, output: run.stdout + run.stderr };
}

function tmp() {
  const dir = mkdtempSync(join(tmpdir(), "denied-strings-"));
  dirs.push(dir);
  return dir;
}

function git(repo, ...args) {
  const run = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  if (run.status !== 0) throw new Error(`git ${args[0]} failed: ${run.stderr}`);
  return run.stdout.trim();
}
