/**
 * The time budget of the tests (AGENTS.md › Tests). `run.mjs` fails a run of the main suite when a
 * case or a file takes longer than its limit. A file in the nightly lane has no limit.
 */
import { relative } from "node:path";

/** The limits that the rule asks for, in seconds. */
export const TARGET = { case: 2, file: 10 };

/**
 * The limits that fail a run, in seconds: a third above the slowest case and file of ten CI runs,
 * because one hosted runner can be half as fast as the next. Lower them when the slow tests get
 * faster, until they are the target.
 */
export const LIMITS = { case: 20, file: 45 };

/** What is above its limit. `slowFiles` has the limits of the known slow files: `slow-files.json`. */
export function overBudget(files, slowFiles, lane) {
  return files
    .filter(({ file }) => !(file in lane))
    .flatMap(({ file, seconds, cases }) => {
      const limit = { ...LIMITS, ...limitsOf(file, slowFiles) };
      return [
        { name: file, seconds, limit: limit.file },
        ...cases.map((one) => ({
          name: `${file} › ${one.name}`,
          seconds: one.seconds,
          limit: limit.case,
        })),
      ];
    })
    .filter(({ seconds, limit }) => seconds > limit)
    .map(
      ({ name, seconds, limit }) =>
        `${name}: ${Number(seconds.toFixed(1))} s, the limit is ${limit} s`,
    );
}

/**
 * The files that an entry of `slow-files.json` is for. An entry that ends with `*` is for each file
 * that starts with it, so the parts of a split file keep the limits.
 */
export function limitedFiles(entry, files) {
  return files.filter((file) =>
    entry.endsWith("*") ? file.startsWith(entry.slice(0, -1)) : file === entry,
  );
}

function limitsOf(file, slowFiles) {
  const entry = Object.keys(slowFiles).find((name) => limitedFiles(name, [file]).length > 0);
  return slowFiles[entry];
}

/**
 * The result of each test file, with its cases, from the `test:complete` events of the runner. A case
 * is a test without subtests. `unitProcess` runs each of its files as one test, so there the first
 * level is the file.
 */
export function results(events, cwd, unitProcess) {
  const tests = new Map();
  const parents = new Set();
  const key = (entryFile, id) => `${entryFile}\n${id}`;
  for (const event of events) {
    if (event.nesting > 0 && (event.entryFile === undefined || event.testId === undefined)) {
      throw new Error(
        `Node ${process.version} does not name the file of a test: use Node 24.22 up`,
      );
    }
    if (event.entryFile === undefined) continue;
    tests.set(key(event.entryFile, event.testId), event);
    parents.add(key(event.entryFile, event.parentId));
  }

  const files = new Map();
  const add = (file, { details }) =>
    files.set(file, {
      file,
      seconds: details.duration_ms / 1000,
      passed: details.passed,
      cases: [],
    });
  for (const event of events) {
    const { entryFile, nesting, name, file } = event;
    if (nesting !== 0) continue;
    if (entryFile === unitProcess) add(name, event);
    else if (entryFile === undefined && name === file && file !== unitProcess)
      add(relative(cwd, file), event);
  }

  for (const [id, { entryFile, parentId, name, details }] of tests) {
    const names = [name];
    for (let up = tests.get(key(entryFile, parentId)); up; ) {
      names.unshift(up.name);
      up = tests.get(key(entryFile, up.parentId));
    }
    // In the unit process: the file, then the suite around its tests.
    const unit = entryFile === unitProcess;
    const file = files.get(unit ? names[0] : relative(cwd, entryFile));
    if (!file) continue;
    // With `report-before-exit.mjs`, the process of a file with a failed test can end with code 0.
    if (!details.passed) file.passed = false;
    const path = unit ? names.slice(2) : names;
    if (details.type === "suite" || parents.has(id) || path.length === 0) continue;
    file.cases.push({
      name: path.join(" › "),
      seconds: details.duration_ms / 1000,
      passed: details.passed,
    });
  }
  return [...files.values()];
}
