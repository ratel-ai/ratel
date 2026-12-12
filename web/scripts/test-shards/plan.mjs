/**
 * Which test files share one process, and which shard runs each file. `run.mjs` runs the plan.
 *
 * A file is isolated (it has a process of its own) when one of these is true:
 *   - it can load the embedded Postgres, itself or through any module that it imports;
 *   - it imports a module that registers test hooks: the module loads one time in a process, so its
 *     hooks would be on the first file only;
 *   - it, or a test helper that it imports, imports a Node module that starts a server, a process or
 *     a thread;
 *   - `isolated.json` lists it, or a folder that it is in, with the reason.
 * Each other file is a pure unit file. The unit files of a shard share one process.
 */
import { globSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/** The embedded Postgres, and the driver of drizzle that loads it. */
const DATABASE = /^(@electric-sql|drizzle-orm)\/pglite(\/|$)/;
const ISOLATING_MODULES = new Set(
  ["child_process", "cluster", "http", "http2", "https", "net", "worker_threads"].flatMap(
    (name) => [name, `node:${name}`],
  ),
);
const HOOKS =
  /^import\s*\{[^}]*\b(?:before|after|beforeEach|afterEach)\b[^}]*\}\s*from\s*["']node:test["']/m;
const TEST_HELPER = /\/tests?\/|[^/]*(?:fake|fixture|support|test)[^/]*$/;
const EXTENSIONS = ["", ".ts", ".tsx", ".mts", ".mjs", ".js", "/index.ts", "/index.tsx"];
/** A new unit file or database file has no time in an empty timing file. */
const NO_TIMES = { unit: 0.1, isolated: 5 };

/**
 * Split the files into `total` shards that take about the same time: the slowest file first, each
 * file to the shard with the least time so far. The unit files go first, on their own, so that the
 * unit processes are equal too. A time is the seconds that a file holds one of the runner's slots,
 * with the start of its process. The same files always give the same shards. The isolated files of a
 * shard are in the order to start them. The unit files are in the order of their names, so new times
 * do not change which file runs before which.
 */
export function planShards(files, total, seconds) {
  const shards = Array.from({ length: total }, () => ({
    unit: [],
    isolated: [],
    unitSeconds: 0,
    seconds: 0,
  }));
  for (const isolated of [false, true]) {
    const group = files.filter((file) => file.isolated === isolated).map(({ file }) => file);
    const known = group.map((file) => seconds[file]).filter((time) => time !== undefined);
    const unknown = median(known) ?? (isolated ? NO_TIMES.isolated : NO_TIMES.unit);
    const weighted = group.map((file) => ({ file, time: seconds[file] ?? unknown }));
    for (const { file, time } of weighted.sort(
      (a, b) => b.time - a.time || compare(a.file, b.file),
    )) {
      const shard = shards.reduce((least, next) => (next.seconds < least.seconds ? next : least));
      shard[isolated ? "isolated" : "unit"].push(file);
      shard.seconds += time;
      if (!isolated) shard.unitSeconds += time;
    }
  }
  for (const { unit } of shards) unit.sort(compare);
  return shards;
}

/** Why each file is isolated, or undefined for a unit file. */
export function classifyFiles(cwd, files, listed) {
  checkEntries("isolated.json", listed, files);
  const entries = Object.entries(listed);
  const modules = new Map();
  return new Map(
    files.map((file) => {
      const entry = entries.find(([name]) => covers(name, file));
      if (entry) return [file, `listed: ${entry[1]}`];
      return [file, isolatingImport(join(cwd, file), cwd, modules)];
    }),
  );
}

/** Fails when an entry of a list is for no test file. */
export function checkEntries(list, entries, files) {
  const gone = Object.keys(entries).filter((entry) => !files.some((file) => covers(entry, file)));
  if (gone.length > 0) throw new Error(`${list} names no test file:\n${gone.join("\n")}`);
}

export function parseShard(value = "1/1") {
  const match = /^(\d+)\/(\d+)$/.exec(value);
  const [index, total] = [Number(match?.[1]), Number(match?.[2])];
  if (!match || index < 1 || index > total) {
    throw new Error(`a shard is <index>/<total> with 1 <= index <= total, got "${value}"`);
  }
  return { index, total };
}

/** The globs of the package's `test` script: one list, so a shard run and `pnpm test` agree. */
export function testGlobs(script) {
  const globs = [...script.matchAll(/"([^"]*\*[^"]*)"/g)].map((match) => match[1]);
  if (globs.length === 0) throw new Error(`no test globs in the test script: ${script}`);
  return globs;
}

export function testFiles(cwd, globs) {
  const files = globs.flatMap((glob) => {
    const matches = globSync(glob, { cwd, exclude: (path) => path.includes("node_modules") });
    if (matches.length === 0) throw new Error(`no test files: ${glob}`);
    return matches;
  });
  return [...new Set(files)].sort(compare);
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : mean(sorted[middle - 1], sorted[middle]);
}

/** An entry is a file, or a folder when it ends with `/`. */
function covers(entry, file) {
  return entry.endsWith("/") ? file.startsWith(entry) : file === entry;
}

function mean(a, b) {
  return a === undefined ? undefined : (a + b) / 2;
}

function isolatingImport(start, cwd, modules) {
  const seen = new Set([start]);
  let other;
  for (const path of seen) {
    const imports = importsOf(path, cwd, modules);
    if (imports.packages.some((name) => DATABASE.test(name))) {
      return "database";
    }
    if (imports.hooks && path !== start) other ??= `hooks of ${relative(cwd, path)}`;
    if (path === start || TEST_HELPER.test(relative(cwd, path))) {
      other ??= imports.packages.find((name) => ISOLATING_MODULES.has(name));
    }
    for (const file of imports.files) seen.add(file);
  }
  return other;
}

/** The packages and the source files that a module imports. A type import loads nothing. */
function importsOf(path, cwd, modules) {
  const cached = modules.get(path);
  if (cached) return cached;
  const imports = { packages: [], files: [], hooks: false };
  modules.set(path, imports);
  if (!/\.[cm]?[jt]sx?$/.test(path)) return imports;
  const source = readFileSync(path, "utf8");
  imports.hooks = HOOKS.test(source);
  const statement =
    /^\s*(?:import|export)\s+(?!type\b)(?:[^;'"]*?\bfrom\s*)?["']([^"']+)["']|\b(?:import|require)\(\s*["']([^"']+)["']/gm;
  for (const match of source.matchAll(statement)) {
    const name = match[1] ?? match[2];
    const file = sourceFile(name, path, cwd);
    if (file) imports.files.push(file);
    else imports.packages.push(name);
  }
  return imports;
}

function sourceFile(name, importer, cwd) {
  const base = name.startsWith("@/")
    ? join(cwd, "src", name.slice(2))
    : name.startsWith(".")
      ? resolve(dirname(importer), name)
      : undefined;
  if (!base) return undefined;
  const path = EXTENSIONS.map((extension) => base + extension).find(isFile);
  if (!path && !/\.(css|json|svg|png|wasm)$/.test(name)) {
    const stem = base.replace(/\.m?js$/, "");
    return [".ts", ".mts", ".tsx"].map((extension) => stem + extension).find(isFile);
  }
  return path;
}

function isFile(path) {
  return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
}

// Code unit order, not the locale: the same plan on every machine.
function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
