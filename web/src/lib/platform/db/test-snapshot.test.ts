import assert from "node:assert/strict";
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type TestContext, test } from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { migratedSnapshot, snapshotFile } from "./test-snapshot";

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = join(HERE, "../../../..");
const A = ["create table a (id int)", "insert into a values (1), (2)"];

test("a second call loads the file and runs no migrations", async (t) => {
  const dir = tempDir(t);
  const runs = migrationRuns(t);

  await migratedSnapshot(A, dir);
  const loaded = await migratedSnapshot(A, dir);

  assert.equal(runs().length, 1);
  assert.match(runs()[0], /2 statements/);
  assert.deepEqual(readdirSync(dir), [snapshotFile(A, dir).slice(dir.length + 1)]);
  assert.equal(await count(loaded, "a"), 2);
});

test("a snapshot built from other migrations is never loaded", async (t) => {
  const dir = tempDir(t);
  const runs = migrationRuns(t);
  await migratedSnapshot(A, dir);

  const changed = [A[0], "insert into a values (1), (2), (3)"];
  const added = [...A, "create table b (id int)"];
  assert.equal(await count(await migratedSnapshot(changed, dir), "a"), 3);
  assert.equal(await count(await migratedSnapshot(added, dir), "b"), 0);
  assert.equal(runs().length, 3);
});

test("the file name depends on the text, the order and the limits of the statements", () => {
  const names = [["ab", "c"], ["a", "bc"], ["c", "ab"], ["abc"], ["ab", "c", ""]].map((list) =>
    snapshotFile(list, "/d"),
  );
  assert.equal(new Set(names).size, names.length);
  assert.equal(snapshotFile(["ab", "c"], "/d"), names[0]);
});

test("the half-written file of a stopped process is not loaded", async (t) => {
  const dir = tempDir(t);
  const runs = migrationRuns(t);
  writeFileSync(`${snapshotFile(A, dir)}.999.tmp`, "half");

  assert.equal(await count(await migratedSnapshot(A, dir), "a"), 2);
  assert.equal(runs().length, 1);
});

test("a directory that cannot be written still gives a snapshot", async (t) => {
  const dir = tempDir(t);
  writeFileSync(join(dir, "file"), "");
  const runs = migrationRuns(t);

  const snapshot = await migratedSnapshot(A, join(dir, "file", "below-a-file"));

  assert.equal(await count(snapshot, "a"), 2);
  assert.equal(runs().length, 1);
});

test("processes that start together never show a half-written snapshot", async (t) => {
  const dir = tempDir(t);
  const file = snapshotFile(A, dir);
  const children = Array.from({ length: 4 }, () => startChild(t, dir));
  await Promise.all(children.map(({ ready }) => ready));

  // Every size that the final name ever has, while the processes write it.
  const sizes = new Set<number>();
  let running = true;
  const watching = (async () => {
    while (running) {
      const size = sizeOf(file);
      if (size !== undefined) sizes.add(size);
      await nextTurn();
    }
  })();
  for (const { child } of children) child.stdin.end("go\n");
  const outputs = await Promise.all(children.map(({ result }) => result));
  running = false;
  await watching;

  assert.deepEqual(
    outputs.map((output) => output.match(/rows=(\d+)/)?.[1]),
    ["2", "2", "2", "2"],
    outputs.join("\n"),
  );
  assert.deepEqual([...sizes], [sizeOf(file)]);
  assert.deepEqual(readdirSync(dir), [file.slice(dir.length + 1)], "no temporary file is left");
});

function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "test-snapshot-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** The lines that a run of the migrations prints, one for each run. */
function migrationRuns(t: TestContext): () => string[] {
  const log = t.mock.method(console, "log", () => {});
  return () =>
    log.mock.calls.map(({ arguments: [line] }) => String(line)).filter((line) => /ran/.test(line));
}

async function count(snapshot: Blob, table: string): Promise<number> {
  const client = new PGlite({ loadDataDir: snapshot });
  try {
    const { rows } = await client.query<{ n: number }>(`select count(*)::int as n from ${table}`);
    return rows[0].n;
  } finally {
    await client.close();
  }
}

/** A process that loads the module, waits for a line on stdin, then asks for the snapshot of `A`. */
function startChild(t: TestContext, dir: string) {
  const code = `
    import { once } from "node:events";
    import { PGlite } from "@electric-sql/pglite";
    import { migratedSnapshot } from ${JSON.stringify(pathToFileURL(join(HERE, "test-snapshot.ts")).href)};
    console.log("ready");
    await once(process.stdin, "data");
    const client = new PGlite({ loadDataDir: await migratedSnapshot(${JSON.stringify(A)}, ${JSON.stringify(dir)}) });
    const { rows } = await client.query("select count(*)::int as n from a");
    console.log("rows=" + rows[0].n);
    process.exit(0);`;
  const child: ChildProcessWithoutNullStreams = spawn(
    process.execPath,
    ["--import", "tsx", "--input-type=module", "--eval", code],
    { cwd: WEB },
  );
  t.after(() => child.kill());
  let output = "";
  let onReady = () => {};
  const started = new Promise<void>((resolve) => {
    onReady = resolve;
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (data) => {
      output += data;
      if (output.includes("ready")) onReady();
    });
  }
  const result = once(child, "close").then(() => output);
  return { child, ready: Promise.race([started, result]), result };
}

function sizeOf(file: string): number | undefined {
  try {
    return readFileSync(file).byteLength;
  } catch {
    return undefined;
  }
}
