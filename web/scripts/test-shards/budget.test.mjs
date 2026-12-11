import assert from "node:assert/strict";
import { test } from "node:test";
import { LIMITS, overBudget, results } from "./budget.mjs";

const file = (name, seconds, ...cases) => ({
  file: name,
  seconds,
  cases: cases.map((time, index) => ({ name: `case ${index + 1}`, seconds: time })),
});

test("a file and its cases at the limit are in the budget", () => {
  const files = [file("a.test.ts", LIMITS.file, LIMITS.case, 0.1)];
  assert.deepEqual(overBudget(files, {}, {}), []);
});

test("a case above the limit is named, with its file, its time and the limit", () => {
  const files = [file("a.test.ts", 30, 1, LIMITS.case + 0.5)];
  assert.deepEqual(overBudget(files, {}, {}), [
    `a.test.ts › case 2: ${LIMITS.case + 0.5} s, the limit is ${LIMITS.case} s`,
  ]);
});

test("a file above the limit is named, also when each of its cases is fast", () => {
  const files = [file("a.test.ts", LIMITS.file + 1, 1, 1), file("b.test.ts", 1, 1)];
  assert.deepEqual(overBudget(files, {}, {}), [
    `a.test.ts: ${LIMITS.file + 1} s, the limit is ${LIMITS.file} s`,
  ]);
});

test("a file in the nightly lane has no budget", () => {
  const files = [file("a.test.ts", 500, 400)];
  assert.deepEqual(overBudget(files, {}, { "a.test.ts": {} }), []);
});

test("a known slow file has its own limits, and the other limit stays", () => {
  const known = { "a.test.ts": { file: 100 } };
  assert.deepEqual(overBudget([file("a.test.ts", 100, 1)], known, {}), []);
  assert.deepEqual(overBudget([file("a.test.ts", 101, LIMITS.case + 1)], known, {}), [
    "a.test.ts: 101 s, the limit is 100 s",
    `a.test.ts › case 1: ${LIMITS.case + 1} s, the limit is ${LIMITS.case} s`,
  ]);
});

test("the limits of a known slow file hold for the parts that it is split into", () => {
  const known = { "src/queue/safety*": { file: 100, case: 90 } };
  assert.deepEqual(overBudget([file("src/queue/safety-logs.test.ts", 99, 89)], known, {}), []);
  assert.equal(overBudget([file("src/queue/other.test.ts", 99, 1)], known, {}).length, 1);
});

const CWD = "/web";
const UNIT = "/web/unit-process.mjs";
const event = (entryFile, testId, parentId, name, seconds, over = {}) => ({
  entryFile,
  testId,
  parentId,
  name,
  nesting: parentId === 0 ? 0 : 1,
  details: { type: "test", passed: true, duration_ms: seconds * 1000, ...over },
});
/** The event of a test file that has its own process. */
const ofFile = (path, seconds, over = {}) => ({
  ...event(undefined, 1, 0, path, seconds, over),
  file: path,
});

test("a case is a test without subtests, and it belongs to the file that the runner started", () => {
  const a = "/web/src/a.test.ts";
  const events = [
    event(a, 2, 1, "in a suite", 1),
    event(a, 1, 0, "suite", 1, { type: "suite" }),
    event(a, 4, 3, "sub", 2, { passed: false }),
    event(a, 3, 0, "parent", 2, { passed: false }),
    ofFile(a, 4),
  ];
  assert.deepEqual(results(events, CWD, UNIT), [
    {
      file: "src/a.test.ts",
      seconds: 4,
      passed: false,
      cases: [
        { name: "suite › in a suite", seconds: 1, passed: true },
        { name: "parent › sub", seconds: 2, passed: false },
      ],
    },
  ]);
});

test("a unit file is one test of the shared process", () => {
  const events = [
    event(UNIT, 3, 2, "one", 1),
    event(UNIT, 2, 1, "file", 1, { type: "suite" }),
    event(UNIT, 1, 0, "src/a.test.ts", 3),
    event(UNIT, 4, 0, "src/empty.test.ts", 2),
    ofFile(UNIT, 5),
  ];
  assert.deepEqual(results(events, CWD, UNIT), [
    {
      file: "src/a.test.ts",
      seconds: 3,
      passed: true,
      cases: [{ name: "one", seconds: 1, passed: true }],
    },
    { file: "src/empty.test.ts", seconds: 2, passed: true, cases: [] },
  ]);
});

// Without these fields each case would be in no file, and the check would pass.
test("a Node version that does not name the file of a test is refused", () => {
  const { entryFile, ...old } = event("/web/src/a.test.ts", 2, 1, "x", 1);
  assert.throws(() => results([old], CWD, UNIT), /Node/);
});
