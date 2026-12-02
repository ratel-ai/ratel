#!/usr/bin/env node
// pnpm perf:compare <base> <head>: the baseline pages on two refs, built and timed on this
// machine against the same database, as a Markdown table for a pull request's body: per page the
// median TTFB, shell and stream end, the median of each timing span the server printed, and how
// many times each lookup (flag.enabled, the session) ran per page load.
//
// Each ref is checked out in a git worktree of its own under the system's temp folder
// (ratel-perf-*/<sha>), installed and built. The Cloud edition is the default: each worktree gets
// a worktree of ratel-platform at ee/src, linked with scripts/link-ee.mjs, and the server runs
// with PERF_COMPOSITION=cloud and the DEV_AUTH_BYPASS session of web/.env.local. The
// ratel-platform ref is `--ee-ref`, else the branch of the same name in ratel-platform, else its
// main. `--oss` measures the open-source edition instead, with no ee/src. The two servers run one
// after the other on the same port, against the database of pnpm perf:seed (run it first; its
// project and dashboard are used for both). Every worktree it made is removed when it ends,
// also when it fails or is interrupted.
//
//   pnpm perf:compare main HEAD
//   pnpm perf:compare main HEAD --oss                   the open-source edition
//   pnpm perf:compare main HEAD --ee-ref main           ratel-platform's main for both refs
//   pnpm perf:compare main HEAD --ee-ref a --ee-ref b   a for the base, b for the head
//   pnpm perf:compare main HEAD --runs 10 --analyze     also first-load JS (5 minutes a ref)
//   pnpm perf:compare main HEAD --rounds 2              alternate the refs, runs split per round
//   --out <file>   also write the table there

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { eeRefFor, givenEeRefs, seededTarget } from "./edition.mjs";
import { baselinePages, compareTable, summarize } from "./measure.mjs";
import { buildWeb, measurePages, perfServerEnv, startServer } from "./run.mjs";

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ROOT = resolve(WEB, "..");
const EE = join(ROOT, "ee/src");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    runs: { type: "string", default: process.env.PERF_RUNS ?? "10" },
    rounds: { type: "string", default: "1" },
    analyze: { type: "boolean", default: false },
    oss: { type: "boolean", default: false },
    "ee-ref": { type: "string", multiple: true },
    out: { type: "string" },
  },
});
const [baseRef, headRef] = positionals;
if (!baseRef || !headRef) {
  process.stderr.write(
    "usage: pnpm perf:compare <base> <head> [--oss] [--ee-ref ref] [--runs n] [--rounds n] [--analyze]\n",
  );
  process.exit(2);
}

const composition = values.oss ? "" : (process.env.PERF_COMPOSITION ?? "cloud");
const cloud = composition === "cloud";
if (cloud && !existsSync(EE))
  throw new Error(
    "the Cloud edition needs ratel-platform checked out at ee/src; --oss measures the open-source edition",
  );
const seedFile = join(WEB, ".perf/seed.json");
if (!existsSync(seedFile)) throw new Error("run pnpm perf:seed first");
const pages = baselinePages(
  seededTarget(JSON.parse(readFileSync(seedFile, "utf8")), cloud ? "cloud" : "oss", process.env),
);
const env = perfServerEnv({ ...process.env, PERF_COMPOSITION: composition });
const runs = Number(values.runs);
const rounds = Math.max(1, Number(values.rounds));

// Everything made under one temp folder, removed at the end whatever happens.
const TREES = mkdtempSync(join(os.tmpdir(), "ratel-perf-"));
const made = [];
let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  // A ratel-platform worktree sits inside its ratel worktree: remove it first.
  for (const { repo, dir } of made.reverse())
    spawnSync("git", ["worktree", "remove", "--force", dir], { cwd: repo, stdio: "ignore" });
  rmSync(TREES, { recursive: true, force: true });
  for (const repo of new Set([ROOT, ...(cloud ? [EE] : [])]))
    spawnSync("git", ["worktree", "prune"], { cwd: repo, stdio: "ignore" });
}
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
  process.once(signal, () => {
    cleanup();
    process.exit(130);
  });

try {
  await main();
} finally {
  cleanup();
}

async function main() {
  const eeGiven = givenEeRefs(values["ee-ref"]);
  const currentBranch = git(ROOT, ["branch", "--show-current"]);
  const refs = [baseRef, headRef].map((ref, index) => {
    const sha = git(ROOT, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    if (!sha) throw new Error(`unknown ref: ${ref}`);
    const ee = cloud ? eeRef(ref, eeGiven[index], currentBranch) : null;
    return { ref, sha, ee, dir: prepare(sha, ee, index) };
  });

  const measuredOf = new Map(refs.map(({ dir }) => [dir, new Map()]));
  for (let round = 0; round < rounds; round++) {
    // Alternate the order, so neither ref always runs on a colder machine.
    const order = round % 2 === 0 ? refs : [...refs].reverse();
    for (const { sha, dir, ref } of order) {
      process.stderr.write(`round ${round + 1}: ${ref} (${sha.slice(0, 12)})\n`);
      const server = await startServer(join(dir, "web"), env);
      try {
        const share = Math.ceil(runs / rounds);
        for (const { page, runs: pageRuns, spans } of await measurePages(server.url, pages, {
          runs: share,
          server,
        })) {
          const all = measuredOf.get(dir);
          const sofar = all.get(page.name) ?? { runs: [], spans: {}, requests: 0 };
          for (const [name, durations] of Object.entries(spans))
            sofar.spans[name] = [...(sofar.spans[name] ?? []), ...durations];
          // The spans include the warm-up's.
          all.set(page.name, {
            runs: [...sofar.runs, ...pageRuns],
            spans: sofar.spans,
            requests: sofar.requests + pageRuns.length + 1,
          });
        }
      } finally {
        await server.stop();
      }
    }
  }

  const measured = refs.map(({ dir }) => ({
    pages: pages.map((page) => {
      const { runs: pageRuns, spans, requests } = measuredOf.get(dir).get(page.name);
      return { ...page, summary: summarize(pageRuns), spans, requests };
    }),
  }));

  let firstLoad;
  if (values.analyze) {
    firstLoad = {};
    for (const [index, { dir }] of refs.entries()) {
      const out = join(dir, "web/.perf/analyze.json");
      const run = spawnSync(
        "node",
        [join(WEB, "scripts/perf/analyze.mjs"), "--quiet", "--web", join(dir, "web"), "--out", out],
        { cwd: join(dir, "web"), stdio: "inherit", env },
      );
      if (run.status !== 0) throw new Error(`perf:analyze failed in ${dir}`);
      const report = JSON.parse(readFileSync(out, "utf8"));
      firstLoad[index === 0 ? "base" : "head"] = Object.fromEntries(
        report.routes.map(({ name, js }) => [name, js.gzip]),
      );
    }
  }

  const label = ({ ref, sha, ee }) =>
    `${ref} (\`${sha.slice(0, 7)}\`${ee ? `, ee \`${ee.sha.slice(0, 7)}\`` : ""})`;
  const edition = cloud
    ? `Cloud edition (ratel-platform ${refs.map(({ ee }) => ee.ref).join(" / ")})`
    : "open-source edition";
  const table = [
    `Console timings, \`pnpm perf:compare ${baseRef} ${headRef}\`: ${runs} runs per page, local production build, ${edition}, medians.`,
    "",
    compareTable(measured[0], measured[1], {
      baseLabel: label(refs[0]),
      headLabel: label(refs[1]),
      firstLoad,
    }),
    "",
  ].join("\n");
  process.stdout.write(table);
  if (values.out) {
    mkdirSync(dirname(values.out), { recursive: true });
    writeFileSync(values.out, table);
  }
}

/** The ratel-platform ref and commit to build with `ref`. */
function eeRef(ref, given, currentBranch) {
  const exists = (name) => git(EE, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`]) !== "";
  const chosen = eeRefFor(ref, { given, currentBranch, exists });
  const sha = git(EE, ["rev-parse", "--verify", "--quiet", `${chosen}^{commit}`]);
  if (!sha) throw new Error(`ratel-platform has no ref ${chosen}`);
  return { ref: chosen, sha };
}

/** A worktree of `sha` (with ratel-platform's `ee` at ee/src), installed and built. */
function prepare(sha, ee, index) {
  const dir = join(TREES, `${index === 0 ? "base" : "head"}-${sha.slice(0, 12)}`);
  run("git", ["worktree", "add", "--detach", dir, sha], ROOT);
  made.push({ repo: ROOT, dir });
  if (ee) {
    const eeDir = join(dir, "ee/src");
    run("git", ["worktree", "add", "--detach", eeDir, ee.sha], EE);
    made.push({ repo: EE, dir: eeDir });
  }
  run("pnpm", ["install", "--frozen-lockfile", "--prefer-offline"], dir);
  if (ee) {
    run("node", ["scripts/link-ee.mjs"], dir);
    // The edition's own tables: a Cloud server migrates only the core's at boot.
    run("pnpm", ["exec", "tsx", "src/src/db/migrate-cli.ts"], join(dir, "ee"), env);
  }
  buildWeb(join(dir, "web"), env);
  return dir;
}

function run(command, args, cwd, runEnv = process.env) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env: runEnv });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed in ${cwd}`);
}

function git(cwd, args) {
  return spawnSync("git", args, { cwd, encoding: "utf8" }).stdout.trim();
}
