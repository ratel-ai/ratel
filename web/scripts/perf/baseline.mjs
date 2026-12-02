#!/usr/bin/env node
// pnpm perf:baseline: Overview, a dashboard, Traces and Agent health, timed on a production build.
// Each page is asked once to warm up, then `--runs` times (10); for each, the median and p90 of
// TTFB, of the time until the console shell's HTML arrived and of the end of the stream (see
// measure.mjs), the server's timing spans (`[perf]` lines, RATEL_PERF_LOG=1) and the first-load JS
// of pnpm perf:analyze. Writes docs/perf/console-baseline.md and .perf/baseline.json with the
// commit it measured.
//
// Locally (the default) it builds web/ as `pnpm build` does, starts it on PERF_PORT (3210) against
// the database of pnpm perf:seed (run that first) and reads the project and dashboard from
// .perf/seed.json. The open-source composition: the seeded project is the local operator's.
//
// Parameters, from the environment and never committed:
//   PERF_BASE_URL      measure a running deployment instead (staging): no build, no server spans
//   PERF_COOKIE        the session's Cookie header, for a deployment that needs one
//   PERF_PROJECT_ID    the project to open (default: .perf/seed.json)
//   PERF_DASHBOARD_ID  the dashboard to open (default: .perf/seed.json)
//   PERF_DATABASE_URL  the local database (default: `ratel_perf` beside DATABASE_URL)
//
//   --runs <n>         runs per page (10)        --no-build    reuse web/.next as it is
//   --no-analyze       leave first-load JS out   --no-write    print only
//   --out <file>       the Markdown (docs/perf/console-baseline.md)

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { analyzeTable } from "./bundle.mjs";
import { baselinePages, spanMedians, summarize, timingTable } from "./measure.mjs";
import { buildWeb, measurePages, perfServerEnv, startServer } from "./run.mjs";

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ROOT = resolve(WEB, "..");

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
  },
});
const runs = Number(values.runs);
const remote = process.env.PERF_BASE_URL?.replace(/\/+$/, "");
const commit = git(["rev-parse", "HEAD"]);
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
  const env = perfServerEnv(process.env);
  if (values.build && !values["no-build"]) buildWeb(WEB, env);
  const server = await startServer(WEB, env);
  try {
    result = await measurePages(server.url, pages, { runs, server });
  } finally {
    await server.stop();
  }
}

const measured = result.map(({ page, runs: pageRuns, spans }) => ({
  ...page,
  summary: summarize(pageRuns),
  spans: spanMedians(spans),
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
    env: perfServerEnv(process.env),
  });
  if (run.status !== 0) throw new Error("perf:analyze failed");
  analysis = JSON.parse(readFileSync(join(WEB, ".perf/analyze.json"), "utf8"));
}

const report = {
  commit,
  dirty,
  target: remote
    ? "deployment"
    : `local production build (${perfServerEnv(process.env).RATEL_COMPOSITION || "open-source"} composition)`,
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
writeFileSync(join(WEB, ".perf/baseline.json"), `${JSON.stringify(report, null, 2)}\n`);
const markdown = baselineMarkdown(report);
if (values.write && !values["no-write"]) {
  mkdirSync(dirname(values.out), { recursive: true });
  writeFileSync(values.out, markdown);
  process.stdout.write(`Written to ${relative(process.cwd(), values.out)}\n`);
}
process.stdout.write(`\n${timingTable(measured)}\n`);

function targetIds() {
  const seedFile = join(WEB, ".perf/seed.json");
  const seed = existsSync(seedFile) ? JSON.parse(readFileSync(seedFile, "utf8")) : {};
  const projectId = process.env.PERF_PROJECT_ID ?? seed.projectId;
  const dashboardId = process.env.PERF_DASHBOARD_ID ?? seed.dashboardId;
  if (!projectId || !dashboardId)
    throw new Error(
      "no project to measure: run pnpm perf:seed, or set PERF_PROJECT_ID and PERF_DASHBOARD_ID",
    );
  return { projectId, dashboardId };
}

function git(args) {
  return spawnSync("git", args, { cwd: ROOT, encoding: "utf8" }).stdout.trim();
}

function baselineMarkdown(r) {
  const spanRows = r.pages.flatMap(({ label, spans }) =>
    spans.map(
      ({ name, count, median }) =>
        `| ${label} | \`${name}\` | ${Math.round(median)} ms | ${count} |`,
    ),
  );
  const lines = [
    "# Console performance baseline",
    "",
    `Commit \`${r.commit}\`${r.dirty ? " (with uncommitted changes)" : ""}, measured ${r.measuredAt.slice(0, 10)} on a ${r.target}.`,
    `${r.runs} runs per page after one warm-up; machine: ${r.machine}; load average at the end: ${r.load}.`,
    "",
    "Produced by `pnpm perf:seed && pnpm perf:baseline` (`web/scripts/perf/`). Compare a branch with",
    "`pnpm perf:compare <base> <head>`. Timings are wall-clock on one machine: compare runs taken on",
    "the same machine, not numbers from different ones.",
    "",
    "## Page timings",
    "",
    'TTFB: the response headers. Shell: the console shell\'s HTML (`id="main-content"`). Stream end:',
    "the last streamed section. HTML: the page's size as sent.",
    "",
    timingTable(r.pages),
    "",
  ];
  if (spanRows.length)
    lines.push(
      "## Server spans",
      "",
      "Median of each timing span (`lib/contracts/timing-spans.ts`) the server printed while it served",
      "the page's runs, warm-up included; Count is how many times it ran.",
      "",
      "| Page | Span | Median | Count |",
      "|---|---|---:|---:|",
      ...spanRows,
      "",
    );
  if (r.firstLoad)
    lines.push(
      "## First-load JavaScript",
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
      "",
    );
  return `${lines.join("\n")}`;
}
