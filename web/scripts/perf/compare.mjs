#!/usr/bin/env node
// pnpm perf:compare <base> <head>: the baseline pages on two refs, built and timed on this
// machine against the same database, as a Markdown table for a pull request's body.
//
// Each ref is checked out in a git worktree of its own under the system's temp folder
// (ratel-perf/<sha>), installed, and built once: a later compare reuses the build. The two
// servers run one after the other on the same port, against the database of pnpm perf:seed (run
// it first; its project and dashboard ids are used for both). The worktrees have no ee/src, so
// both refs run the open-source composition, as perf:baseline does.
//
//   pnpm perf:compare main HEAD
//   pnpm perf:compare main HEAD --runs 10 --analyze     also first-load JS (5 minutes a ref)
//   pnpm perf:compare main HEAD --rounds 2              alternate the refs, runs split per round
//   --out <file>   also write the table there          --clean   remove the worktrees afterwards

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { baselinePages, compareTable, summarize } from "./measure.mjs";
import { buildWeb, measurePages, perfServerEnv, startServer } from "./run.mjs";

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ROOT = resolve(WEB, "..");
const TREES = join(os.tmpdir(), "ratel-perf");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    runs: { type: "string", default: process.env.PERF_RUNS ?? "10" },
    rounds: { type: "string", default: "1" },
    analyze: { type: "boolean", default: false },
    out: { type: "string" },
    clean: { type: "boolean", default: false },
  },
});
const [baseRef, headRef] = positionals;
if (!baseRef || !headRef) {
  process.stderr.write("usage: pnpm perf:compare <base> <head> [--runs n] [--analyze]\n");
  process.exit(2);
}

const seedFile = join(WEB, ".perf/seed.json");
if (!existsSync(seedFile)) throw new Error("run pnpm perf:seed first");
const seed = JSON.parse(readFileSync(seedFile, "utf8"));
const pages = baselinePages({
  projectId: process.env.PERF_PROJECT_ID ?? seed.projectId,
  dashboardId: process.env.PERF_DASHBOARD_ID ?? seed.dashboardId,
});
const env = perfServerEnv(process.env);
const runs = Number(values.runs);
const rounds = Math.max(1, Number(values.rounds));

const refs = [baseRef, headRef].map((ref) => {
  const sha = git(["rev-parse", "--verify", `${ref}^{commit}`]);
  if (!sha) throw new Error(`unknown ref: ${ref}`);
  return { ref, sha, dir: prepare(sha) };
});

const runsOf = new Map(refs.map(({ sha }) => [sha, new Map()]));
for (let round = 0; round < rounds; round++) {
  // Alternate the order, so neither ref always runs on a colder machine.
  const order = round % 2 === 0 ? refs : [...refs].reverse();
  for (const { sha, dir, ref } of order) {
    process.stderr.write(`round ${round + 1}: ${ref} (${sha.slice(0, 12)})\n`);
    const server = await startServer(join(dir, "web"), env);
    try {
      const share = Math.ceil(runs / rounds);
      for (const { page, runs: pageRuns } of await measurePages(server.url, pages, {
        runs: share,
      })) {
        const all = runsOf.get(sha);
        all.set(page.name, [...(all.get(page.name) ?? []), ...pageRuns]);
      }
    } finally {
      await server.stop();
    }
  }
}

const measured = refs.map(({ sha }) => ({
  pages: pages.map((page) => ({ ...page, summary: summarize(runsOf.get(sha).get(page.name)) })),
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

const label = ({ ref, sha }) => `${ref} (\`${sha.slice(0, 7)}\`)`;
const table = [
  `Console timings, \`pnpm perf:compare ${baseRef} ${headRef}\`: ${runs} runs per page, local production build, medians.`,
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
if (values.clean) for (const { dir } of refs) git(["worktree", "remove", "--force", dir]);

/** A worktree of `sha`, installed and built; reused when it is already built. */
function prepare(sha) {
  const dir = join(TREES, sha.slice(0, 12));
  if (!existsSync(dir)) {
    mkdirSync(TREES, { recursive: true });
    run("git", ["worktree", "add", "--detach", dir, sha], ROOT);
  }
  if (!existsSync(join(dir, "web/.next/BUILD_ID"))) {
    run("pnpm", ["install", "--frozen-lockfile", "--prefer-offline"], dir);
    buildWeb(join(dir, "web"), env);
  }
  return dir;
}

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed in ${cwd}`);
}

function git(args) {
  return spawnSync("git", args, { cwd: ROOT, encoding: "utf8" }).stdout.trim();
}
