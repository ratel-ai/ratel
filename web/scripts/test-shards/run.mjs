/**
 * Run one shard of the main suite: the test files that are not in the nightly lane (`nightly.json`).
 * CI runs it as `pnpm test:ci`, with `TEST_SHARD=<index>/<total>`. A case or a file above its time
 * limit fails the run (`budget.mjs`).
 *
 *   tsx scripts/test-shards/run.mjs [--list] [file …]     from the package folder
 *
 * `--list` prints the plan and runs nothing. With files, it runs only those files, so you can check
 * that a new unit file can share a process. `plan.mjs` has the rule for which files share one.
 *
 * `TEST_NIGHTLY_DIR=<folder>` is the nightly run: the main suite and the lane together, without
 * limits. It writes `result-<index>.json` (the failures) and `coverage-<index>.json` to the folder.
 * `nightly-report.mjs` reads them.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finished } from "node:stream/promises";
import { run } from "node:test";
import { spec } from "node:test/reporters";
import { fileURLToPath } from "node:url";
import "./blocking-stdout.mjs";
import { limitedFiles, overBudget, results, TARGET } from "./budget.mjs";
import { collectCoverage } from "./coverage.mjs";
import {
  checkEntries,
  classifyFiles,
  parseShard,
  planShards,
  testFiles,
  testGlobs,
} from "./plan.mjs";

const UNIT_PROCESS = fileURLToPath(new URL("./unit-process.mjs", import.meta.url));
const BLOCKING_STDOUT = new URL("./blocking-stdout.mjs", import.meta.url).href;
const REPORT_BEFORE_EXIT = new URL("../report-before-exit.mjs", import.meta.url).href;
// Each test process gets its own ClickHouse database, with TEST_CLICKHOUSE_URL (ClickHouse is required).
const TEST_CLICKHOUSE = new URL("../test-clickhouse.mts", import.meta.url).href;
const DATA = "scripts/test-shards";
const cwd = process.cwd();
const nightly = process.env.TEST_NIGHTLY_DIR;

async function main(args) {
  const { index, total } = parseShard(process.env.TEST_SHARD || undefined);
  const list = args.includes("--list");
  const wanted = args.filter((arg) => arg !== "--list");

  const all = testFiles(cwd, testGlobs(readJson("package.json").scripts.test));
  const unknown = wanted.filter((file) => !all.includes(file));
  if (unknown.length > 0) throw new Error(`not a test file: ${unknown.join(", ")}`);

  const reasons = classifyFiles(cwd, all, readJson(`${DATA}/isolated.json`));
  const lane = readJson(`${DATA}/nightly.json`);
  checkEntries("nightly.json", lane, all);
  const suite = nightly ? all : all.filter((file) => !(file in lane));
  const files = (wanted.length > 0 ? wanted : suite).map((file) => ({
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
  const count = all.length - suite.length;
  if (count > 0) log(`${count} file${count > 1 ? "s" : ""} in the nightly lane, not in this run`);
  const shard = shards[index - 1];
  if (!list) return runShard(shard, index, all, lane);
  for (const file of [...shard.unit, ...shard.isolated]) {
    console.log(`${reasons.get(file) ?? "unit"}\t${file}`);
  }
  return true;
}

async function runShard({ unit, isolated }, index, all, lane) {
  const temporary = mkdtempSync(join(tmpdir(), "test-shards-"));
  try {
    const unitFiles = join(temporary, "unit.json");
    writeFileSync(unitFiles, JSON.stringify(unit));
    process.env.TEST_SHARDS_UNIT_FILES = unitFiles;
    const reports = join(temporary, "coverage");
    const coverage = nightly ? collectCoverage(cwd) : undefined;
    if (coverage) {
      mkdirSync(reports);
      process.env.NODE_V8_COVERAGE = reports;
    }
    const events = run({
      files: [
        ...(unit.length > 0 ? [UNIT_PROCESS] : []),
        ...isolated.map((file) => join(cwd, file)),
      ],
      concurrency: Number(process.env.TEST_CONCURRENCY || 4),
      // Only for the test processes. `forceExit: true` also stops this one, before its report ends.
      // The preloads do not replace each other: one keeps a logger out of the report, another
      // fails a file that stops before its last test, and the last gives it its ClickHouse.
      execArgv: [
        "--test-force-exit",
        ...["--import", BLOCKING_STDOUT],
        ...["--import", REPORT_BEFORE_EXIT],
        ...["--import", TEST_CLICKHOUSE],
      ],
    });

    const completed = [];
    let success = false;
    events.on("test:complete", (event) => {
      completed.push(event);
      // The end of a test file: its process has written its report.
      if (event.nesting === 0 && event.entryFile === undefined) coverage?.read(reports);
    });
    events.on("test:summary", (summary) => {
      if (summary.file === undefined) success = summary.success;
    });
    const report = events.compose(spec);
    report.pipe(process.stdout);
    await finished(report);

    const done = new Map(results(completed, cwd, UNIT_PROCESS).map((file) => [file.file, file]));
    for (const [kind, files] of Object.entries({ unit, isolated })) {
      for (const file of files) {
        if (done.has(file)) log(`time ${kind} ${done.get(file).seconds.toFixed(3)} ${file}`);
      }
    }
    const missing = [...unit, ...isolated].filter((file) => !done.has(file));
    if (missing.length > 0) throw new Error(`the runner did not finish:\n${missing.join("\n")}`);
    const files = [...done.values()];
    if (coverage) writeNightlyResult(files, lane, index, coverage.scripts());
    else if (!inBudget(files, all, lane)) return false;
    return success;
  } finally {
    rmSync(temporary, { recursive: true });
  }
}

/** Write the failures and the coverage of this shard for `nightly-report.mjs`. */
function writeNightlyResult(files, lane, index, coverage) {
  const failed = files
    .filter(({ passed }) => !passed)
    .map(({ file, cases }) => ({
      file,
      lane: file in lane,
      cases: cases.filter(({ passed }) => !passed).map(({ name }) => name),
    }));
  mkdirSync(nightly, { recursive: true });
  const write = (name, data) =>
    writeFileSync(join(nightly, `${name}-${index}.json`), JSON.stringify(data));
  write("coverage", coverage);
  write("result", { files: files.length, failed });
}

function inBudget(files, all, lane) {
  const slowFiles = readJson(`${DATA}/slow-files.json`);
  // Not an error: a split of a slow file can leave the old name here.
  for (const entry of Object.keys(slowFiles)) {
    if (limitedFiles(entry, all).length === 0) log(`slow-files.json: no file for ${entry}`);
  }
  const slow = files.filter(({ seconds }) => seconds > TARGET.file).length;
  const cases = files.flatMap((file) => file.cases);
  const slowCases = cases.filter(({ seconds }) => seconds > TARGET.case).length;
  log(
    `above the target: ${slow} of ${files.length} files (${TARGET.file} s), ` +
      `${slowCases} of ${cases.length} cases (${TARGET.case} s)`,
  );
  const over = overBudget(files, slowFiles, lane);
  if (over.length > 0) {
    console.error(
      `[test-shards] above the time limit:\n${over.join("\n")}\n` +
        "Make the test faster, or move its file to the nightly lane: " +
        "scripts/test-shards/nightly.json. AGENTS.md › Tests has the rule.",
    );
  }
  return over.length === 0;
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
