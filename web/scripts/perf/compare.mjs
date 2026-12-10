#!/usr/bin/env node
// pnpm perf:compare <base> <head>: the baseline pages on two refs, built and timed on this
// machine against the same database, as a Markdown table for a pull request's body: per page the
// median TTFB, shell and stream end, the median of each timing span the server printed, and how
// many times each lookup (flag.enabled, the session) ran per page load.
//
// Each ref is built in a git worktree of its own under web/.perf/builds/<sha>-<ee sha|oss>
// (builds.mjs), installed and built once and kept: a later compare with the same ref (the same
// base for two branches) reuses its build and says so; `--rebuild` builds again. At most three
// builds are kept. The Cloud edition is the default: each worktree gets a worktree of
// ratel-platform at ee/src, linked with scripts/link-ee.mjs, and the server runs with
// PERF_COMPOSITION=cloud and the DEV_AUTH_BYPASS session of web/.env.local. The ratel-platform ref
// is `--ee-ref`, else the branch of the same name in ratel-platform, else its main. `--oss`
// measures the open-source edition instead, with no ee/src. The two servers run one after the
// other on the same port, against the database of pnpm perf:seed (run it first; its project and
// dashboard are used for both).
//
//   pnpm perf:compare main HEAD
//   pnpm perf:compare main HEAD --oss                   the open-source edition
//   pnpm perf:compare main HEAD --ee-ref main           ratel-platform's main for both refs
//   pnpm perf:compare main HEAD --ee-ref a --ee-ref b   a for the base, b for the head
//   pnpm perf:compare main HEAD --runs 10 --analyze     also first-load JS (5 minutes a ref)
//   pnpm perf:compare main HEAD --rounds 2              alternate the refs, runs split per round
//   pnpm perf:compare main HEAD --rebuild               build both refs again
//   --out <file>   also write the table there

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { keptBuild, pruneBuilds } from "./builds.mjs";
import { assertLocalPerfDatabase } from "./database.mjs";
import { eeRefFor, givenEeRefs, seededTarget } from "./edition.mjs";
import { baselinePages, compareTable, summarize } from "./measure.mjs";
import { measurePages, perfServerEnv, startServer } from "./run.mjs";

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ROOT = resolve(WEB, "..");
const EE = join(ROOT, "ee/src");
const BUILDS = join(WEB, ".perf/builds");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    runs: { type: "string", default: process.env.PERF_RUNS ?? "10" },
    rounds: { type: "string", default: "1" },
    analyze: { type: "boolean", default: false },
    oss: { type: "boolean", default: false },
    "ee-ref": { type: "string", multiple: true },
    out: { type: "string" },
    rebuild: { type: "boolean", default: false },
  },
});
const [baseRef, headRef] = positionals;
if (!baseRef || !headRef) {
  process.stderr.write(
    "usage: pnpm perf:compare <base> <head> [--oss] [--ee-ref ref] [--runs n] [--rounds n] [--analyze] [--rebuild]\n",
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
await assertLocalPerfDatabase(env.DATABASE_URL, env);
const runs = Number(values.runs);
const rounds = Math.max(1, Number(values.rounds));

await main();

async function main() {
  const eeGiven = givenEeRefs(values["ee-ref"]);
  const currentBranch = git(ROOT, ["branch", "--show-current"]);
  const refs = [baseRef, headRef].map((ref, index) => {
    const sha = git(ROOT, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    if (!sha) throw new Error(`unknown ref: ${ref}`);
    const ee = cloud ? eeRef(ref, eeGiven[index], currentBranch) : null;
    const { dir, key } = keptBuild({
      builds: BUILDS,
      root: ROOT,
      eeRepo: cloud ? EE : null,
      sha,
      ee,
      env,
      rebuild: values.rebuild,
      label: `${index === 0 ? "the base" : "the head"} ${ref}`,
    });
    return { ref, sha, ee, dir, key };
  });
  pruneBuilds({
    builds: BUILDS,
    root: ROOT,
    eeRepo: cloud ? EE : null,
    inUse: refs.map(({ key }) => key),
  });

  const measuredOf = new Map(refs.map((entry) => [entry, new Map()]));
  for (let round = 0; round < rounds; round++) {
    // Alternate the order, so neither ref always runs on a colder machine.
    const order = round % 2 === 0 ? refs : [...refs].reverse();
    for (const entry of order) {
      const { sha, dir, ref } = entry;
      process.stderr.write(`round ${round + 1}: ${ref} (${sha.slice(0, 12)})\n`);
      const server = await startServer(join(dir, "web"), env);
      try {
        const share = Math.ceil(runs / rounds);
        for (const { page, runs: pageRuns, spans } of await measurePages(server.url, pages, {
          runs: share,
          server,
        })) {
          const all = measuredOf.get(entry);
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

  const measured = refs.map((entry) => ({
    pages: pages.map((page) => {
      const { runs: pageRuns, spans, requests } = measuredOf.get(entry).get(page.name);
      return { ...page, summary: summarize(pageRuns), spans, requests };
    }),
  }));

  let firstLoad;
  if (values.analyze) {
    firstLoad = {};
    for (const [index, { dir }] of refs.entries()) {
      const out = join(dir, "web/.perf/analyze.json");
      // A kept build's commit does not change: its analysis from an earlier compare still holds.
      if (existsSync(out)) process.stderr.write(`perf: reusing the analysis in ${out}\n`);
      else {
        const run = spawnSync(
          "node",
          [
            join(WEB, "scripts/perf/analyze.mjs"),
            "--quiet",
            "--web",
            join(dir, "web"),
            "--out",
            out,
          ],
          { cwd: join(dir, "web"), stdio: "inherit", env },
        );
        if (run.status !== 0) throw new Error(`perf:analyze failed in ${dir}`);
      }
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

function git(cwd, args) {
  return spawnSync("git", args, { cwd, encoding: "utf8" }).stdout.trim();
}
