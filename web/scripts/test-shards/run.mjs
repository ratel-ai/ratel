/**
 * Run one shard of the test suite. CI runs it as `pnpm test:ci`, with `TEST_SHARD=<index>/<total>`.
 *
 *   tsx scripts/test-shards/run.mjs [--list] [file …]     from the package folder
 *
 * `--list` prints the plan and runs nothing. With files, it runs only those files, so you can check
 * that a new unit file can share a process. `plan.mjs` has the rule for which files share one.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { finished } from "node:stream/promises";
import { run } from "node:test";
import { spec } from "node:test/reporters";
import { fileURLToPath } from "node:url";
import "./blocking-stdout.mjs";
import { classifyFiles, parseShard, planShards, testFiles, testGlobs } from "./plan.mjs";

const UNIT_PROCESS = fileURLToPath(new URL("./unit-process.mjs", import.meta.url));
const BLOCKING_STDOUT = new URL("./blocking-stdout.mjs", import.meta.url).href;
const REPORT_BEFORE_EXIT = new URL("../report-before-exit.mjs", import.meta.url).href;
const DATA = "scripts/test-shards";
const cwd = process.cwd();

async function main(args) {
  const { index, total } = parseShard(process.env.TEST_SHARD || undefined);
  const list = args.includes("--list");
  const wanted = args.filter((arg) => arg !== "--list");

  const all = testFiles(cwd, testGlobs(readJson("package.json").scripts.test));
  const unknown = wanted.filter((file) => !all.includes(file));
  if (unknown.length > 0) throw new Error(`not a test file: ${unknown.join(", ")}`);

  const reasons = classifyFiles(cwd, all, readJson(`${DATA}/isolated.json`));
  const files = (wanted.length > 0 ? wanted : all).map((file) => ({
    file,
    isolated: reasons.get(file) !== undefined,
  }));
  const shards = planShards(files, total, readJson(`${DATA}/timings.json`));
  for (const [i, { unit, isolated, unitSeconds, seconds }] of shards.entries()) {
    log(
      `${i + 1}/${total}: ${isolated.length} isolated files, ${unit.length} unit files in one process ` +
        `(${Math.round(unitSeconds)} s), ${Math.round(seconds)} s in all${i + 1 === index ? " <- this run" : ""}`,
    );
  }
  const shard = shards[index - 1];
  if (!list) return runShard(shard);
  for (const file of [...shard.unit, ...shard.isolated]) {
    console.log(`${reasons.get(file) ?? "unit"}\t${file}`);
  }
  return true;
}

async function runShard({ unit, isolated }) {
  const temporary = mkdtempSync(join(tmpdir(), "test-shards-"));
  try {
    const unitFiles = join(temporary, "unit.json");
    writeFileSync(unitFiles, JSON.stringify(unit));
    process.env.TEST_SHARDS_UNIT_FILES = unitFiles;
    const events = run({
      files: [
        ...(unit.length > 0 ? [UNIT_PROCESS] : []),
        ...isolated.map((file) => join(cwd, file)),
      ],
      concurrency: Number(process.env.TEST_CONCURRENCY || 4),
      // Only for the test processes. `forceExit: true` also stops this one, before its report ends.
      // The preloads do not replace each other: one keeps a logger out of the report, and the other
      // fails a file that stops before its last test.
      execArgv: [
        "--test-force-exit",
        ...["--import", BLOCKING_STDOUT],
        ...["--import", REPORT_BEFORE_EXIT],
      ],
    });

    const times = new Map();
    let success = false;
    events.on("test:complete", ({ name, nesting, file, details }) => {
      if (nesting !== 0) return;
      const done = file === UNIT_PROCESS ? name : name === file ? relative(cwd, file) : undefined;
      if (done) times.set(done, details.duration_ms / 1000);
    });
    events.on("test:summary", (summary) => {
      if (summary.file === undefined) success = summary.success;
    });
    const report = events.compose(spec);
    report.pipe(process.stdout);
    await finished(report);

    for (const [kind, files] of Object.entries({ unit, isolated })) {
      for (const file of files) {
        if (times.has(file)) log(`time ${kind} ${times.get(file).toFixed(3)} ${file}`);
      }
    }
    const missing = [...unit, ...isolated].filter((file) => !times.has(file));
    if (missing.length > 0) throw new Error(`the runner did not finish:\n${missing.join("\n")}`);
    return success;
  } finally {
    rmSync(temporary, { recursive: true });
  }
}

function readJson(file) {
  return JSON.parse(readFileSync(join(cwd, file), "utf8"));
}

function log(line) {
  console.log(`[test-shards] ${line}`);
}

let ok = false;
try {
  ok = await main(process.argv.slice(2));
} catch (error) {
  console.error(`[test-shards] ${error.message}`);
}
process.exit(ok ? 0 : 1);
