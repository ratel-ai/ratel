#!/usr/bin/env node
// pnpm perf:analyze: first-load JavaScript (gzip) of the four baseline pages, and the modules
// that weigh most in each, from Turbopack's bundle analyzer (`next analyze`). The analyzer
// compiles a production bundle of its own under .next/diagnostics/analyze and writes no app
// build, so `next build` and next.config.ts are untouched.
//
//   pnpm perf:analyze                      analyze, then write .perf/analyze.json and print
//   pnpm perf:analyze --reuse              read the latest saved analysis instead of compiling
//   pnpm perf:analyze --snapshot <name>    name the analysis (default: the commit's short sha)
//   pnpm perf:analyze --out <file>         where the JSON goes
//   pnpm perf:analyze --top <n>            how many modules to list per page (default 15)
//   pnpm perf:analyze --web <dir>          analyze another checkout's web/ (perf:compare)

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { analyzeTable, BASELINE_ROUTES, firstLoad, kb, parseJsonLines } from "./bundle.mjs";
import { webEnv } from "./run.mjs";

const OWN_WEB = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

const { values } = parseArgs({
  options: {
    web: { type: "string", default: OWN_WEB },
    reuse: { type: "boolean", default: false },
    snapshot: { type: "string" },
    out: { type: "string" },
    top: { type: "string", default: "15" },
    quiet: { type: "boolean", default: false },
  },
});

const WEB = resolve(values.web);
const NEXT = join(WEB, "node_modules/next/dist/bin/next");
const out = values.out ?? join(WEB, ".perf/analyze.json");
const commit = git(["rev-parse", "HEAD"]);
const snapshot = values.snapshot ?? (values.reuse ? undefined : commit.slice(0, 12));

if (!values.reuse) {
  // As `pnpm build` does: the edition's routes when ee/src is checked out, the MCP views.
  run("node", ["../scripts/link-ee.mjs", "--auto"]);
  run("pnpm", ["mcp-apps:build"]);
  run("node", [NEXT, "analyze", "--output", "--snapshot", snapshot]);
}

const routes = BASELINE_ROUTES.map(({ name, route }) => {
  const args = ["analyze", "export", "--route", route];
  if (snapshot) args.push("--snapshot", snapshot);
  const exported = spawnSync("node", [NEXT, ...args], {
    cwd: WEB,
    encoding: "utf8",
    maxBuffer: 1024 * 1024 * 1024,
  });
  if (exported.status !== 0) {
    process.stderr.write(exported.stderr);
    throw new Error(`next analyze export failed for ${route}`);
  }
  return {
    name,
    route,
    ...firstLoad(parseJsonLines(exported.stdout), { top: Number(values.top) }),
  };
});

const report = {
  commit,
  dirty: git(["status", "--porcelain"]).length > 0,
  snapshot: snapshot ?? latestSnapshot(),
  // The edition's routes are linked when ee/src is checked out; RATEL_COMPOSITION picks Cloud.
  eeLinked: existsSync(join(WEB, "../ee/src")),
  // As Next reads it: the process's own value, else web/.env.local's.
  composition: webEnv(process.env).RATEL_COMPOSITION || "oss",
  measuredAt: new Date().toISOString(),
  sizes: "Turbopack analyzer: size as written, gzip as compressed_size",
  routes,
};
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);

if (!values.quiet) {
  const lines = [
    `First-load JS at ${commit.slice(0, 12)}${report.dirty ? " (dirty)" : ""}, ${report.composition} composition`,
    "",
  ];
  lines.push(analyzeTable(report), "");
  for (const { name, heaviest } of routes) {
    lines.push(
      `Heaviest in ${name}: ${heaviest.map((m) => `${m.module} ${kb(m.gzip)}`).join(", ")}`,
    );
  }
  lines.push("", `Written to ${out}`);
  process.stdout.write(`${lines.join("\n")}\n`);
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: WEB, stdio: "inherit" });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed`);
}

function git(args) {
  return spawnSync("git", args, { cwd: WEB, encoding: "utf8" }).stdout.trim();
}

function latestSnapshot() {
  const history = join(WEB, ".next/diagnostics/analyze/history/history.json");
  return JSON.parse(readFileSync(history, "utf8")).snapshots[0]?.name ?? null;
}
