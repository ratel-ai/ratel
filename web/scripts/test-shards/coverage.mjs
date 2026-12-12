/**
 * The coverage of `src/lib` in the nightly run, from the raw reports that V8 writes
 * (`NODE_V8_COVERAGE`).
 *
 *   node scripts/test-shards/coverage.mjs compare <before.json> <after.json>
 *
 * The coverage of Node's test runner is wrong here. tsx puts a module on a few long lines, and Node
 * counts each TypeScript line of a long line as covered when one of them ran. So this reads the
 * source map of the module and looks up each piece of code.
 *
 * Each process writes a report of about 35 MB, so a shard reads and removes them while it runs.
 */
import { readdirSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const NOT_MEASURED = /\.test\.|\/tests?\//;
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Adds up the raw reports of many processes. */
export function collectCoverage(cwd) {
  const scripts = new Map();
  return {
    /** Read and remove the reports in `folder`. A report that is not complete yet stays. */
    read(folder) {
      for (const name of readdirSync(folder)) {
        let report;
        try {
          report = JSON.parse(readFileSync(join(folder, name), "utf8"));
        } catch {
          continue;
        }
        addReport(scripts, cwd, report);
        rmSync(join(folder, name));
      }
    },
    /** Each loaded script: the line of each piece of its code, and `1` for each piece that ran. */
    scripts() {
      return [...scripts.values()].map(({ file, form, map, starts, ran }) => {
        const pieces = [...segments(map.mappings)];
        return {
          file,
          form,
          lines: pieces.map(({ original }) => original),
          ran: pieces.map(({ line, column }) => ran[starts[line] + column]).join(""),
        };
      });
    },
  };
}

/**
 * The lines with code of each file, and those of them where all the code ran, from the scripts of
 * each shard. The shards add up piece by piece: a test file can move to another shard, and that must
 * not change a figure.
 */
export function coveredLines(shards) {
  const scripts = new Map();
  for (const script of shards.flat()) {
    const id = `${script.file} ${script.form}`;
    const ran = scripts.get(id)?.ran ?? [...script.ran].map(() => false);
    for (const [at, piece] of [...script.ran].entries()) ran[at] ||= piece === "1";
    scripts.set(id, { ...script, ran });
  }
  const files = {};
  for (const { file, lines, ran } of scripts.values()) {
    const missed = new Set(lines.filter((_, at) => !ran[at]));
    const { lines: known, covered } = files[file] ?? { lines: [], covered: [] };
    files[file] = {
      lines: union(known, lines),
      covered: union(
        covered,
        lines.filter((line) => !missed.has(line)),
      ),
    };
  }
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** A Markdown table with the coverage of each top-level area of `src/lib`. */
export function areaTable(files) {
  const areas = areasOf(files);
  const row = (name, { files: count, lines, covered }) =>
    `| ${name} | ${count} | ${lines} | ${covered} | ${((100 * covered) / (lines || 1)).toFixed(1)} |`;
  const total = { files: 0, lines: 0, covered: 0 };
  for (const area of areas.values()) for (const key in total) total[key] += area[key];
  return [
    "| Area | Files | Lines | Covered | % |",
    "|---|---:|---:|---:|---:|",
    ...[...areas].map(([name, area]) => row(name, area)),
    row("**Total**", total),
  ].join("\n");
}

/**
 * What changed between two nightly runs. It compares covered lines, not percentages: a file that no
 * test loads is in no report, so its area can show a higher percentage.
 */
export function compareCoverage(before, after) {
  const [old, now] = [areasOf(before), areasOf(after)];
  const covered = (files, file) => files[file]?.covered.length ?? 0;
  const less = Object.keys(before).filter((file) => covered(after, file) < covered(before, file));
  return [
    "| Area | Covered before | Covered after | Change |",
    "|---|---:|---:|---:|",
    ...[...new Set([...old.keys(), ...now.keys()])].sort().map((name) => {
      const [was, is] = [old.get(name)?.covered ?? 0, now.get(name)?.covered ?? 0];
      return `| ${name} | ${was} | ${is} | ${is > was ? "+" : ""}${is - was} |`;
    }),
    "",
    ...(less.length > 0
      ? [
          "Files with fewer covered lines:",
          ...less.map((file) => `- ${file}: ${covered(before, file)} -> ${covered(after, file)}`),
        ]
      : ["No file has fewer covered lines."]),
  ].join("\n");
}

function areasOf(files) {
  const areas = new Map();
  for (const [file, { lines, covered }] of Object.entries(files)) {
    const name = /^src\/lib\/([^/]+)\//.exec(file)?.[1] ?? "(files of src/lib)";
    const area = areas.get(name) ?? { files: 0, lines: 0, covered: 0 };
    areas.set(name, {
      files: area.files + 1,
      lines: area.lines + lines.length,
      covered: area.covered + covered.length,
    });
  }
  return new Map([...areas].sort(([a], [b]) => (a < b ? -1 : 1)));
}

function addReport(scripts, cwd, report) {
  const maps = report["source-map-cache"] ?? {};
  for (const { url, functions } of report.result ?? []) {
    const map = maps[url];
    if (!url.startsWith("file:") || !map?.data) continue;
    const file = relative(cwd, fileURLToPath(url));
    if (!file.startsWith("src/lib/") || NOT_MEASURED.test(file)) continue;
    const { starts, length } = lineStarts(map.lineLengths);
    // The same file can have two forms, for example for `import` and for `require`.
    const form = `${length}-${map.data.mappings.length}`;
    const id = `${file} ${form}`;
    if (!scripts.has(id))
      scripts.set(id, { file, form, map: map.data, starts, ran: new Uint8Array(length) });
    const { ran } = scripts.get(id);
    const here = ranIn(functions, length);
    for (let at = 0; at < length; at += 1) ran[at] |= here[at];
  }
}

/** For each character of a script, 1 when it ran. The ranges are nested, and the innermost counts. */
function ranIn(functions, length) {
  const ran = new Uint8Array(length);
  const ranges = functions.flatMap((one) => one.ranges);
  ranges.sort((a, b) => a.startOffset - b.startOffset || b.endOffset - a.endOffset);
  for (const { startOffset, endOffset, count } of ranges) {
    ran.fill(count > 0 ? 1 : 0, startOffset, endOffset);
  }
  return ran;
}

function lineStarts(lengths) {
  let length = 0;
  const starts = lengths.map((characters) => {
    const start = length;
    length += characters + 1;
    return start;
  });
  return { starts, length };
}

/** The pieces of code of a source map with one source: the place in the script, and its line. */
function* segments(mappings) {
  let original = 1;
  for (const [line, text] of mappings.split(";").entries()) {
    let column = 0;
    for (const segment of text.split(",")) {
      const [columns, , lines] = numbers(segment);
      if (columns === undefined) continue;
      column += columns;
      if (lines === undefined) continue;
      original += lines;
      yield { line, column, original };
    }
  }
}

/** The numbers of a source map segment: base 64, five bits at a time, with the sign last. */
function numbers(segment) {
  const out = [];
  let value = 0;
  let shift = 0;
  for (const character of segment) {
    const digit = BASE64.indexOf(character);
    value |= (digit & 31) << shift;
    shift += 5;
    if (digit & 32) continue;
    out.push(value & 1 ? -(value >>> 1) : value >>> 1);
    value = 0;
    shift = 0;
  }
  return out;
}

function union(a, b) {
  return [...new Set([...a, ...b])].sort((x, y) => x - y);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...paths] = process.argv.slice(2);
  if (command !== "compare" || paths.length !== 2) {
    console.error("usage: coverage.mjs compare <before.json> <after.json>");
    process.exit(1);
  }
  console.log(compareCoverage(...paths.map((path) => JSON.parse(readFileSync(path, "utf8")))));
}
