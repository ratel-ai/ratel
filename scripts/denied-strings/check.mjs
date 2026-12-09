#!/usr/bin/env node
// The denied-strings check of CI: node scripts/denied-strings/check.mjs [--tracked <file>]
// Run in the repository under test. Exit 1 when a denied string is found, 2 when a list is broken.
//
// Two lists, in the format of patterns.txt:
//   tracked  patterns.txt beside this file. Public, structural patterns only.
//   secret   the DENIED_STRINGS variable, from an Actions secret. Skipped when it is absent (a
//            pull request from a fork gets no secret). An entry above the first section is a name.
//
// What it reads:
//   pull_request  each commit of the pull request (message, paths, added lines), the title, the
//                 body and the head branch name. A later commit does not hide an earlier one.
//   push          each commit that the push adds.
//   other         the whole tree of HEAD.
//
// The pull request texts come from the event file, never from the environment or the command
// line: a runner prints those in its log. The report says where a string is, never what it is.

import { existsSync, readFileSync } from "node:fs";
import { hasCommit, listCommits, scanCommit, scanTree } from "./git.mjs";
import { describeFinding, parsePatterns, scanText } from "./scan.mjs";

const MAX_SHOWN = 50;

try {
  process.exitCode = main();
} catch (error) {
  // A broken list or a failed git command. The message never holds an entry of a list.
  console.error(`::error::denied-strings: ${error.message}`);
  process.exitCode = 2;
}

function main() {
  const patterns = readLists();
  if (patterns.length === 0) {
    console.log("No entry in any list: nothing to check.");
    return 0;
  }

  const repo = process.cwd();
  const eventName = process.env.GITHUB_EVENT_NAME ?? "";
  const event = readEvent();
  const hits =
    eventName === "pull_request" && event.pull_request
      ? scanPullRequest(repo, event.pull_request, patterns)
      : scanPushOrTree(repo, eventName, event, patterns);

  if (hits.length === 0) {
    console.log("No denied string found.");
    return 0;
  }
  console.error(`::error::denied-strings: ${hits.length} match(es). The places are below.`);
  for (const hit of hits.slice(0, MAX_SHOWN)) console.error(`  ${describeFinding(hit)}`);
  if (hits.length > MAX_SHOWN) console.error(`  and ${hits.length - MAX_SHOWN} more`);
  console.error(
    "In a commit: remove the string from every commit (amend or rebase). A later commit does not hide it.\n" +
      "In the PR title, the PR body or the branch name: change it, then push again to run the check.\n" +
      "An entry of the tracked list is a line of scripts/denied-strings/patterns.txt.",
  );
  return 1;
}

function readLists() {
  const flag = process.argv.indexOf("--tracked");
  const trackedFile = flag === -1 ? new URL("patterns.txt", import.meta.url) : process.argv[flag + 1];
  const tracked = parsePatterns(readFileSync(trackedFile, "utf8"), { list: "tracked" });
  console.log(`tracked list: ${count(tracked)}`);

  const secretText = process.env.DENIED_STRINGS ?? "";
  if (secretText.trim() === "") {
    console.log("secret list: absent, skipped");
    return tracked;
  }
  const secret = parsePatterns(secretText, { list: "secret", defaultScope: "names" });
  // A secret with no entry would pass everything: a broken list must not read as a clean tree.
  if (secret.length === 0) throw new Error("the secret list has no entry");
  console.log(`secret list: ${count(secret)}`);
  return [...tracked, ...secret];
}

function count(patterns) {
  return `${patterns.length} ${patterns.length === 1 ? "entry" : "entries"}`;
}

function readEvent() {
  const file = process.env.GITHUB_EVENT_PATH;
  return file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
}

function scanPullRequest(repo, pull, patterns) {
  const commits = listCommits(repo, [`${pull.base.sha}..${pull.head.sha}`]);
  console.log(`Reading the pull request texts and ${commits.length} commit(s).`);
  return [
    ...scanText(pull.title ?? "", patterns, { where: "PR title" }),
    ...scanText(pull.body ?? "", patterns, { where: "PR body" }),
    ...scanText(pull.head.ref ?? "", patterns, { where: "head branch name" }),
    ...commits.flatMap((sha) => scanCommit(repo, sha, patterns)),
  ];
}

function scanPushOrTree(repo, eventName, event, patterns) {
  if (eventName === "push" && hasCommit(repo, event.before) && hasCommit(repo, event.after)) {
    const commits = listCommits(repo, [`${event.before}..${event.after}`]);
    console.log(`Reading ${commits.length} pushed commit(s).`);
    return commits.flatMap((sha) => scanCommit(repo, sha, patterns));
  }
  console.log("Reading the whole tree of HEAD.");
  return scanTree(repo, "HEAD", patterns);
}
