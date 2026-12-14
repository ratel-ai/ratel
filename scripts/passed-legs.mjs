#!/usr/bin/env node
// Skip a leg of ci.yml when a run already passed it with the same inputs.
//
//   passed-legs.mjs find <dir>           before the legs: the hash of each, and which passed
//   passed-legs.mjs prune <leg> <dir>    in a leg: delete the files that its hash leaves out
//   passed-legs.mjs mark <leg> <hash>    after a leg passed, all its shards: write its marker
//
// The hash of a leg covers the whole tree of the commit, so it covers the lockfile, ci.yml and these
// scripts too. It leaves out only EXCLUDED, minus what the leg reads (LEGS). A path that no rule names
// is in the hash. The rule is true because a leg cannot read a file that is not there: `prune` deletes
// it, and web/Dockerfile copies none of these files into an image.
//
// A marker is one empty S3 object, <PREFIX>/<leg>/<hash>, with the address of the run that passed.
// The bucket and the region come from the environment (repository variables in ci.yml): this
// repository is public and names neither. No store, no marker, no access or any other error: the leg
// runs.
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export const PREFIX = "ci-passed-ratel";
const AWS_TIMEOUT_MS = 20_000;
const CI = ".github/workflows/ci.yml";

/** Files that no leg reads. Only people and other workflows read them; AGENTS.md has the proof. */
export const EXCLUDED = [
  /^docs\/.+\.(md|gif)$/,
  /^(README|AGENTS|CLAUDE|CONTRIBUTING|CHANGELOG|CODE_OF_CONDUCT|RELEASING|SECURITY)\.md$/,
  /^llms\.txt$/,
  /^\.claude\//,
  /^examples\//,
  /^\.github\/dependabot\.yml$/,
  /^\.github\/workflows\/(claude|deploy-templates|image|markdown-links|mark-passed|nightly|pr-title|release-please)\.yml$/,
];

/** The legs: the jobs of ci.yml that cost time. Each with the excluded files that it does read. */
export const LEGS = {
  "design-system": [],
  "platform-build": [],
  "platform-typecheck": [],
  // scripts/deploy-buttons.test.mjs
  "platform-checks": [
    /^README\.md$/,
    /^docs\/self-hosting\/aws-production\.md$/,
    /^\.github\/workflows\/deploy-templates\.yml$/,
  ],
  // web/src/config-reference.test.ts
  "platform-test": [/^docs\/settings\.md$/],
  "kafka-ingest": [],
  // The run with telemetry.clickhouse.only on (RTL-2252): the verify skill's script and its helper.
  clickhouse: [/^\.claude\/skills\/verify\/[^/]+\.(sh|mts)$/],
  deploy: [],
  "platform-image": [],
  "platform-compose": [],
  "platform-quick-start": [],
};

async function main([command, ...args]) {
  if (command === "find" && args.length === 1) return find(...args);
  if (command === "prune" && args.length === 2) return prune(...args);
  if (command === "mark" && args.length === 2) return mark(...args);
  throw new Error("usage: passed-legs.mjs find <dir> | prune <leg> <dir> | mark <leg> <hash>");
}

async function find(dir) {
  const hashes = legHashes(dir);
  const stored = store() !== null;
  const lookups = await Promise.all(
    Object.entries(hashes).map(async ([leg, hash]) => {
      if (!stored) return { leg, reason: "no marker store" };
      try {
        return { leg, run: await readMarker(leg, hash) };
      } catch (error) {
        return { leg, reason: `no marker: ${oneLine(error)}` };
      }
    }),
  );

  // Without a store no hash goes out, so no job starts to write a marker.
  const passed = lookups.filter(({ run }) => run).map(({ leg }) => leg);
  const marked = JSON.stringify(stored ? hashes : {});
  write("GITHUB_OUTPUT", `hashes=${marked}\npassed=${JSON.stringify(passed)}\n`);
  const rows = lookups.map(({ leg, run, reason }) => {
    const answer = run ? `skipped, passed in ${run}` : `runs: ${reason}`;
    console.log(`${leg} ${hashes[leg]} ${answer}`);
    return `| \`${leg}\` | ${answer} | \`${hashes[leg].slice(0, 12)}\` |`;
  });
  write("GITHUB_STEP_SUMMARY", `| Leg | Answer | Inputs |\n|---|---|---|\n${rows.join("\n")}\n`);
}

/** Delete from the checkout what the hash of the leg leaves out. */
export function prune(leg, dir) {
  requireLeg(leg);
  const files = treeFiles(dir)
    .map(({ path }) => path)
    .filter((path) => isExcluded(leg, path));
  for (const file of files) rmSync(join(dir, file));
  console.log(`${leg}: deleted ${files.length} files that its hash leaves out`);
}

async function mark(leg, hash) {
  requireLeg(leg);
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`not a hash: "${hash}"`);
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env;
  const run = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`;
  try {
    await s3("put-object", leg, hash, ["--metadata", `run=${run}`]);
    console.log(`${leg}: marked ${hash}`);
  } catch (error) {
    console.log(`::warning::${leg} passed, but its marker was not written: ${oneLine(error)}`);
  }
}

export function legHashes(dir) {
  const version = cacheVersion(git(dir, "show", `HEAD:${CI}`));
  const files = treeFiles(dir);
  return Object.fromEntries(
    Object.keys(LEGS).map((leg) => {
      const inputs = files.filter(({ path }) => !isExcluded(leg, path)).map(({ entry }) => entry);
      const text = [leg, version, ...inputs].join("\0");
      return [leg, createHash("sha256").update(text).digest("hex")];
    }),
  );
}

export function isExcluded(leg, path) {
  const matches = (rule) => rule.test(path);
  return EXCLUDED.some(matches) && !LEGS[leg].some(matches);
}

/** CACHE_VERSION in the text of ci.yml. A person bumps it to run every leg again. */
export function cacheVersion(ci) {
  const found = [...ci.matchAll(/^ {2}CACHE_VERSION: "(\d+)"$/gm)];
  if (found.length !== 1) throw new Error(`${CI} has ${found.length} lines CACHE_VERSION: "<n>"`);
  return found[0][1];
}

// Git's own list of the commit: mode, object hash and path. It reads no file of the checkout.
function treeFiles(dir) {
  return git(dir, "ls-tree", "-r", "-z", "--full-tree", "HEAD")
    .split("\0")
    .filter(Boolean)
    .map((entry) => ({ entry, path: entry.slice(entry.indexOf("\t") + 1) }));
}

/** The address of the run that passed. Throws when there is no marker, or no answer. */
async function readMarker(leg, hash) {
  const { Metadata } = JSON.parse(await s3("head-object", leg, hash));
  return Metadata?.run ?? "an unnamed run";
}

async function s3(operation, leg, hash, extra = []) {
  const place = store();
  if (place === null) throw new Error("no marker store");
  const { stdout } = await promisify(execFile)(
    "aws",
    [
      ...["s3api", operation, "--bucket", place.bucket, "--key", `${PREFIX}/${leg}/${hash}`],
      ...[...extra, "--region", place.region, "--output", "json"],
    ],
    {
      timeout: AWS_TIMEOUT_MS,
      // With no role, do not ask the runner's own metadata service for one.
      env: { ...process.env, AWS_EC2_METADATA_DISABLED: "true", AWS_MAX_ATTEMPTS: "2" },
    },
  );
  return stdout;
}

/** The bucket and its region, or null when the environment does not name both. */
function store() {
  const { MARKERS_BUCKET: bucket, MARKERS_REGION: region } = process.env;
  return bucket && region ? { bucket, region } : null;
}

function git(dir, ...args) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", maxBuffer: 1 << 26 });
}

function requireLeg(leg) {
  if (!Object.hasOwn(LEGS, leg)) throw new Error(`not a leg of ci.yml: "${leg}"`);
}

// A lookup that fails is the normal answer for new inputs: one line of it is enough.
function oneLine(error) {
  return (error.stderr || error.message).trim().split("\n").at(-1);
}

function write(variable, text) {
  if (process.env[variable]) appendFileSync(process.env[variable], text);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`[passed-legs] ${error.message}`);
    process.exitCode = 1;
  });
}
