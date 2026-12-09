// Reading commits for the denied-strings check.

import { spawnSync } from "node:child_process";
import { scanDiff, scanText } from "./scan.mjs";

// The tree every git repository has: a diff from it adds every line of a commit's tree.
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
// No attribute, driver or user setting may change or hide what the diff shows.
const DIFF = [
  "-U0",
  "--text",
  "--no-color",
  "--no-renames",
  "--no-ext-diff",
  "--no-textconv",
  "--src-prefix=a/",
  "--dst-prefix=b/",
];

export function git(repo, args, { input } = {}) {
  const r = spawnSync("git", ["-C", repo, "-c", "core.quotePath=false", ...args], {
    encoding: "utf8",
    input,
    maxBuffer: 2 ** 30,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.trim()}`);
  return r.stdout;
}

/** What one commit adds: its message, its paths, its lines. A merge adds what no parent has. */
export function scanCommit(repo, sha, patterns) {
  const message = git(repo, ["show", "-s", "--format=%B", sha]);
  const diff = git(repo, ["show", "--format=", "--remerge-diff", ...DIFF, sha]);
  return [
    ...scanText(message, patterns, { where: "commit message" }),
    ...scanDiff(diff, patterns),
  ].map((h) => ({
    ...h,
    source: sha.slice(0, 9),
  }));
}

/** Everything a commit's tree holds. */
export function scanTree(repo, ref, patterns) {
  return scanDiff(git(repo, ["diff", ...DIFF, EMPTY_TREE, ref]), patterns);
}

export function listCommits(repo, args) {
  return git(repo, ["rev-list", ...args])
    .split("\n")
    .filter(Boolean);
}

/** True when the repository has this commit. */
export function hasCommit(repo, sha) {
  if (!sha || /^0+$/.test(sha)) return false;
  try {
    git(repo, ["cat-file", "-e", `${sha}^{commit}`]);
    return true;
  } catch {
    return false;
  }
}
