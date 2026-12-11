#!/usr/bin/env node
// pnpm perf:baseline: Overview, a dashboard, Traces and Agent health, timed on a production build.
// Each page is asked once to warm up, then `--runs` times (10); for each, the median and p90 of
// TTFB, of the time until the console shell's HTML arrived and of the end of the stream (see
// measure.mjs), the server's timing spans (`[perf]` lines, RATEL_PERF_LOG=1) and the first-load JS
// of pnpm perf:analyze. Writes docs/perf/console-baseline.md and .perf/baseline.json with the
// commits it measured, of ratel and of ratel-platform.
//
// Locally (the default) it builds web/ as `pnpm build` does (without Next's type check), starts it
// on PERF_PORT (3210) against
// the database of pnpm perf:seed (run that first) and reads the project and dashboard from
// .perf/seed.json. The Cloud edition when ratel-platform is checked out at ee/src: PERF_COMPOSITION
// =cloud, the DEV_AUTH_BYPASS session of web/.env.local, ratel-platform's migrations applied to the
// database first, and the project of pnpm perf:seed --cloud. `--oss` (or no ee/src) measures the
// open-source edition and the local operator's project. The Markdown has a section per edition:
// a run replaces its own and keeps the other.
//
// Parameters, from the environment and never committed:
//   PERF_BASE_URL      measure a running deployment instead (staging): no build, no server spans
//   PERF_COOKIE        the session's Cookie header, for a deployment that needs one
//   PERF_PROJECT_ID    the project to open (default: .perf/seed.json)
//   PERF_DASHBOARD_ID  the dashboard to open (default: .perf/seed.json)
//   PERF_DATABASE_URL  the local database (default: `ratel_perf` beside DATABASE_URL)
//
// A clean checkout (nothing changed in web/src, next.config.ts, package.json or packages, nor in
// ee/src) is built in a kept worktree of its commits (builds.mjs, web/.perf/builds), reused by the
// next run of the same commits and by perf:compare; with changes, web/ itself is built.
//
//   --runs <n>         runs per page (10)        --no-build    reuse web/.next as it is
//   --rebuild          build the kept worktree again
//   --no-analyze       leave first-load JS out   --no-write    print only
//   --oss              the open-source edition   --out <file>  the Markdown (docs/perf/console-baseline.md)

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { keptBuild, pruneBuilds } from "./builds.mjs";
import { analyzeTable } from "./bundle.mjs";
import { assertLocalPerfDatabase } from "./database.mjs";
import { seededTarget, withEditionSection } from "./edition.mjs";
import { baselinePages, spanMedians, summarize, timingTable } from "./measure.mjs";
import { buildWeb, measurePages, perfServerEnv, startServer } from "./run.mjs";

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ROOT = resolve(WEB, "..");
const EE = join(ROOT, "ee/src");
const BUILDS = join(WEB, ".perf/builds");

const HEADER = `# Console performance baseline

Overview, a dashboard, Traces and Agent health on a local production build, against the database of
\`pnpm perf:seed\`. Produced by \`pnpm perf:baseline\` (\`web/scripts/perf/\`): the Cloud edition
with ratel-platform checked out at \`ee/src\`, and \`--oss\` for the open-source edition. Compare a
branch with \`pnpm perf:compare <base> <head>\`. Timings are wall-clock on one machine: compare runs
taken on the same machine, not numbers from different ones.`;

const { values } = parseArgs({
  options: {
    runs: { type: "string", default: process.env.PERF_RUNS ?? "10" },
    build: { type: "boolean", default: true },
    "no-build": { type: "boolean", default: false },
    analyze: { type: "boolean", default: true },
    "no-analyze": { type: "boolean", default: false },
    write: { type: "boolean", default: true },
    "no-write": { type: "boolean", default: false },
    out: { type: "string", default: join(ROOT, "docs/perf/console-baseline.md") },
    oss: { type: "boolean", default: false },
    rebuild: { type: "boolean", default: false },
  },
});
const runs = Number(values.runs);
const remote = process.env.PERF_BASE_URL?.replace(/\/+$/, "");
const composition = values.oss
  ? ""
  : (process.env.PERF_COMPOSITION ?? (existsSync(EE) ? "cloud" : ""));
const cloud = composition === "cloud";
const serverEnv = perfServerEnv({ ...process.env, PERF_COMPOSITION: composition });
await assertLocalPerfDatabase(serverEnv.DATABASE_URL, serverEnv);
const commit = git(["rev-parse", "HEAD"]);
const ee = cloud
  ? {
      commit: git(["rev-parse", "HEAD"], EE),
      dirty: git(["status", "--porcelain", "--", "src"], EE).length > 0,
    }
  : null;
// What the app is built from; the perf scripts and docs are not part of it.
const dirty =
  git([
    "status",
    "--porcelain",
    "--",
    "web/src",
    "web/next.config.ts",
    "web/package.json",
    "packages",
  ]).length > 0;
const ids = targetIds();
const pages = baselinePages(ids);

let result;
if (remote) {
  result = await measurePages(remote, pages, { runs, cookie: process.env.PERF_COOKIE });
} else {
  const env = serverEnv;
  if (cloud) {
    // ratel-platform's own tables: a Cloud server migrates only the core's at boot.
    const migrated = spawnSync("pnpm", ["exec", "tsx", "src/src/db/migrate-cli.ts"], {
      cwd: join(ROOT, "ee"),
      stdio: "inherit",
      env,
    });
    if (migrated.status !== 0) throw new Error("ratel-platform's migrations failed");
  }
  let served = WEB;
  if (values.build && !values["no-build"]) {
    if (dirty || ee?.dirty) buildWeb(WEB, env);
    else {
      const eeRepo = cloud ? EE : null;
      const kept = keptBuild({
        builds: BUILDS,
        root: ROOT,
        eeRepo,
        sha: commit,
        ee: ee ? { sha: ee.commit } : null,
        env,
        rebuild: values.rebuild,
        label: "this checkout",
      });
      pruneBuilds({ builds: BUILDS, root: ROOT, eeRepo, inUse: [kept.key] });
      served = join(kept.dir, "web");
    }
  }
  const server = await startServer(served, env);
  try {
    result = await measurePages(server.url, pages, { runs, server });
  } finally {
    await server.stop();
  }
}

// The spans include the warm-up's: one load more than the runs.
const measured = result.map(({ page, runs: pageRuns, spans }) => ({
  ...page,
  summary: summarize(pageRuns),
  spans: spanMedians(spans).map((span) => ({
    ...span,
    perLoad: span.count / (pageRuns.length + 1),
  })),
}));
for (const page of measured) {
  const { statuses, noShell } = page.summary;
  if (statuses.some((status) => status !== 200) || noShell > 0)
    process.stderr.write(
      `warning: ${page.label} answered ${statuses.join(", ")}; ${noShell} run(s) without the shell\n`,
    );
}

let analysis = null;
if (!remote && values.analyze && !values["no-analyze"]) {
  // The same composition as the build that was timed.
  const run = spawnSync("node", [join(WEB, "scripts/perf/analyze.mjs"), "--quiet"], {
    cwd: WEB,
    stdio: "inherit",
    env: serverEnv,
  });
  if (run.status !== 0) throw new Error("perf:analyze failed");
  analysis = JSON.parse(readFileSync(join(WEB, ".perf/analyze.json"), "utf8"));
}

const report = {
  commit,
  dirty,
  composition: remote ? null : cloud ? "cloud" : "oss",
  ee,
  target: remote ? "deployment" : "local production build",
  runs,
  measuredAt: new Date().toISOString(),
  machine: `${os.type()} ${os.release()} ${os.arch()}, ${os.cpus()[0]?.model ?? "cpu"} x${os.cpus().length}, ${Math.round(os.totalmem() / 2 ** 30)} GB, Node ${process.version}`,
  load: os
    .loadavg()
    .map((value) => value.toFixed(1))
    .join(" "),
  pages: measured,
  firstLoad: analysis,
};
mkdirSync(join(WEB, ".perf"), { recursive: true });
writeFileSync(
  join(WEB, `.perf/baseline${report.composition ? `-${report.composition}` : ""}.json`),
  `${JSON.stringify(report, null, 2)}\n`,
);
if (values.write && !values["no-write"]) {
  if (remote)
    throw new Error("a deployment's numbers are not the recorded baseline: use --no-write");
  mkdirSync(dirname(values.out), { recursive: true });
  const existing = existsSync(values.out) ? readFileSync(values.out, "utf8") : null;
  writeFileSync(
    values.out,
    withEditionSection(existing, report.composition, editionMarkdown(report), { header: HEADER }),
  );
  process.stdout.write(`Written to ${relative(process.cwd(), values.out)}\n`);
}
process.stdout.write(`\n${timingTable(measured)}\n`);

function targetIds() {
  const seedFile = join(WEB, ".perf/seed.json");
  const seed = existsSync(seedFile) ? JSON.parse(readFileSync(seedFile, "utf8")) : {};
  return seededTarget(seed, cloud ? "cloud" : "oss", process.env);
}

function git(args, cwd = ROOT) {
  return spawnSync("git", args, { cwd, encoding: "utf8" }).stdout.trim();
}

/** One edition's section: page timings, server spans and first-load JS. */
function editionMarkdown(r) {
  const spanRows = r.pages.flatMap(({ label, spans }) =>
    spans.map(
      ({ name, count, median, perLoad }) =>
        `| ${label} | \`${name}\` | ${Math.round(median)} ms | ${count} | ${Number.isInteger(perLoad) ? perLoad : perLoad.toFixed(1)} |`,
    ),
  );
  const commits = r.ee
    ? `ratel \`${r.commit}\`${r.dirty ? " (with uncommitted changes)" : ""} and ratel-platform \`${r.ee.commit}\`${r.ee.dirty ? " (with uncommitted changes)" : ""}`
    : `Commit \`${r.commit}\`${r.dirty ? " (with uncommitted changes)" : ""}`;
  const lines = [
    `${r.ee ? "At " : ""}${commits}, measured ${r.measuredAt.slice(0, 10)}.`,
    `${r.runs} runs per page after one warm-up; machine: ${r.machine}; load average at the end: ${r.load}.`,
    "",
    "### Page timings",
    "",
    'TTFB: the response headers. Shell: the console shell\'s HTML (`id="main-content"`). Stream end:',
    "the last streamed section. HTML: the page's size as sent.",
    "",
    timingTable(r.pages),
    "",
  ];
  if (spanRows.length)
    lines.push(
      "### Server spans",
      "",
      "Median of each timing span (`lib/contracts/timing-spans.ts`) the server printed while it served",
      "the page's runs, warm-up included. Count is how many times it ran, Per load how many times a",
      "page load ran it.",
      "",
      "| Page | Span | Median | Count | Per load |",
      "|---|---|---:|---:|---:|",
      ...spanRows,
      "",
    );
  if (r.firstLoad)
    lines.push(
      "### First-load JavaScript",
      "",
      `From \`pnpm perf:analyze\` (Turbopack's analyzer) at \`${r.firstLoad.commit.slice(0, 12)}\`, ${r.firstLoad.composition === "oss" ? "open-source" : r.firstLoad.composition} composition: the client chunks the route loads before it is interactive.`,
      "",
      analyzeTable(r.firstLoad),
      "",
      ...r.firstLoad.routes.map(
        ({ name, heaviest }) =>
          `- Heaviest in ${name}: ${heaviest
            .slice(0, 8)
            .map((m) => `${m.module} ${(m.gzip / 1000).toFixed(1)} kB`)
            .join(", ")}`,
      ),
    );
  return lines.join("\n");
}
