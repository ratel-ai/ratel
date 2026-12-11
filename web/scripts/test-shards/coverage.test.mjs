import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { areaTable, collectCoverage, compareCoverage, coveredLines } from "./coverage.mjs";

const TSX = import.meta.resolve("tsx");
const MODULE = `// A comment is no code.
export interface Shape {
  size: number;
}

export function area(shape: Shape, round: boolean): number {
  if (round) {
    return Math.round(shape.size);
  }
  try {
    return shape.size;
  } catch (error) {
    console.error(error);
    throw error;
  }
}

export const unused = () => {
  return 1;
};
`;

// tsx puts a module on a few long lines. The line coverage of Node reads those lines, so it counts
// the catch block and the unused function as covered.
test("a line is covered when all its code ran, as the TypeScript source shows it", (t) => {
  const { cwd, run, collected } = project(t);
  run('import { area } from "./src/lib/shapes/area.ts"; area({ size: 1 }, false);');
  const { lines, covered } = collected()["src/lib/shapes/area.ts"];
  assert.deepEqual(lines.filter(isCode), [6, 7, 8, 10, 11, 12, 13, 14, 18, 19]);
  // Not line 7: the block that starts there did not run.
  assert.deepEqual(covered.filter(isCode), [6, 10, 11]);
  assert.deepEqual(readdirSync(join(cwd, "v8")), [], "the raw reports are removed");
});

test("the processes add up, also a process that a test starts", (t) => {
  const { run, collected } = project(t);
  run(
    `import { spawnSync } from "node:child_process";
     import { area } from "./src/lib/shapes/area.ts";
     area({ size: 1 }, false);
     if (!process.env.CHILD) {
       spawnSync(process.execPath, [...process.execArgv, process.argv[1]], { env: { ...process.env, CHILD: "1" } });
     } else area({ size: 1 }, true);`,
  );
  const { covered } = collected()["src/lib/shapes/area.ts"];
  assert.deepEqual(covered.filter(isCode), [6, 7, 8, 10, 11]);
});

test("a test file and a file outside src/lib are not in the coverage", (t) => {
  const { run, collected } = project(t, {
    "src/lib/shapes/area.test.ts": "export const x = 1;",
    "src/lib/shapes/tests/support.ts": "export const x = 1;",
    "src/app/page.ts": "export const x = 1;",
  });
  run(
    'import "./src/lib/shapes/area.test.ts"; import "./src/lib/shapes/tests/support.ts"; import "./src/app/page.ts"; import "./src/lib/shapes/area.ts";',
  );
  assert.deepEqual(Object.keys(collected()), ["src/lib/shapes/area.ts"]);
});

test("a report that a process still writes stays for the next time", (t) => {
  const { cwd } = project(t);
  const half = join(cwd, "v8", "coverage-1-1-0.json");
  writeFileSync(half, '{"result":[');
  const coverage = collectCoverage(cwd);
  coverage.read(join(cwd, "v8"));
  assert.deepEqual(readdirSync(join(cwd, "v8")), ["coverage-1-1-0.json"]);
  assert.deepEqual(coverage.scripts(), []);
});

const of = (lines, covered) => ({ lines, covered });
const BEFORE = {
  "src/lib/ingest/a.ts": of([1, 2, 3, 4], [1, 2, 3]),
  "src/lib/ingest/b.ts": of([1, 2], [1, 2]),
  "src/lib/config.ts": of([1], []),
};

// Without this, the figures change when a test file moves to another shard.
test("a line is covered when one shard ran a part of it and another shard the rest", () => {
  const a = { file: "src/lib/a.ts", form: "1", lines: [1, 2, 2, 3] };
  assert.deepEqual(
    coveredLines([
      [{ ...a, ran: "1100" }],
      [
        { ...a, ran: "0010" },
        { file: "src/lib/b.ts", form: "1", lines: [1], ran: "1" },
      ],
    ]),
    { "src/lib/a.ts": of([1, 2, 3], [1, 2]), "src/lib/b.ts": of([1], [1]) },
  );
});

test("a file that loads in two forms has the lines that one of them ran", () => {
  const file = "src/lib/a.ts";
  assert.deepEqual(
    coveredLines([
      [
        { file, form: "import", lines: [1, 2], ran: "10" },
        { file, form: "require", lines: [1, 2, 3], ran: "010" },
      ],
    ]),
    { [file]: of([1, 2, 3], [1, 2]) },
  );
});

test("the report has one row for each top-level area of src/lib, and the total", () => {
  assert.equal(
    areaTable(BEFORE),
    [
      "| Area | Files | Lines | Covered | % |",
      "|---|---:|---:|---:|---:|",
      "| (files of src/lib) | 1 | 1 | 0 | 0.0 |",
      "| ingest | 2 | 6 | 5 | 83.3 |",
      "| **Total** | 3 | 7 | 5 | 71.4 |",
    ].join("\n"),
  );
});

// A file that no test loads is in no report. Its area can then show a higher percentage.
test("the comparison names each area and each file that lost covered lines", () => {
  const after = {
    "src/lib/ingest/a.ts": of([1, 2, 3, 4], [1, 2]),
    "src/lib/config.ts": of([1], [1]),
  };
  assert.equal(
    compareCoverage(BEFORE, after),
    [
      "| Area | Covered before | Covered after | Change |",
      "|---|---:|---:|---:|",
      "| (files of src/lib) | 0 | 1 | +1 |",
      "| ingest | 5 | 2 | -3 |",
      "",
      "Files with fewer covered lines:",
      "- src/lib/ingest/a.ts: 3 -> 2",
      "- src/lib/ingest/b.ts: 2 -> 0",
    ].join("\n"),
  );
  assert.match(compareCoverage(BEFORE, BEFORE), /No file has fewer covered lines\.$/);
});

/** The lines of MODULE that hold more than a closing bracket. */
function isCode(line) {
  return !/^\s*[})\];]*$/.test(MODULE.split("\n")[line - 1]);
}

function project(t, files = {}) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "coverage-")));
  t.after(() => rmSync(cwd, { recursive: true }));
  const all = { "package.json": '{"type":"module"}', "src/lib/shapes/area.ts": MODULE, ...files };
  for (const [file, text] of Object.entries(all)) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  }
  mkdirSync(join(cwd, "v8"));
  return {
    cwd,
    run(code) {
      writeFileSync(join(cwd, "main.ts"), code);
      const { status, stderr } = spawnSync(process.execPath, ["--import", TSX, "main.ts"], {
        cwd,
        encoding: "utf8",
        env: { PATH: process.env.PATH, NODE_V8_COVERAGE: join(cwd, "v8") },
      });
      assert.equal(status, 0, stderr);
    },
    collected() {
      const coverage = collectCoverage(cwd);
      coverage.read(join(cwd, "v8"));
      return coveredLines([coverage.scripts()]);
    },
  };
}
