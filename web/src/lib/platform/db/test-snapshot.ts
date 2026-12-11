import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

// A migrated PGlite, kept as a file that the test processes share. The runner starts one process
// per test file, and replaying every migration in each of them cost about 6 s per file on CI. The
// first process that needs a snapshot runs the migrations and writes the file. The others load it.
//
// This module knows no migrations: an edition passes its own statements.

/** Where the snapshots are: the system's temporary directory, so nothing has to delete them. */
export const SNAPSHOT_DIR = join(tmpdir(), "ratel-test-db");

/**
 * The data directory of a PGlite that ran `statements`, in order, for `loadDataDir`. It comes from
 * the file of exactly these statements when there is one. Without one, the statements run here and
 * the file is written for the next process.
 */
export async function migratedSnapshot(
  statements: readonly string[],
  dir: string = SNAPSHOT_DIR,
): Promise<Blob> {
  const file = snapshotFile(statements, dir);
  const saved = await readFile(file).catch(() => undefined);
  if (saved) return new Blob([saved]);

  const start = performance.now();
  const dump = await migrate(statements);
  const seconds = ((performance.now() - start) / 1000).toFixed(1);
  // biome-ignore lint/suspicious/noConsole: for the test log; no logger runs here
  console.log(`[test-db] ran ${statements.length} statements in ${seconds} s for ${file}`);
  await save(file, dump);
  return dump;
}

/**
 * The file of these statements. Its name is a hash of their text, order and limits and of the
 * PGlite version, so a snapshot of other migrations has another name and is never loaded.
 */
export function snapshotFile(statements: readonly string[], dir: string = SNAPSHOT_DIR): string {
  const content = JSON.stringify([pgliteVersion(), ...statements]);
  return join(dir, `${createHash("sha256").update(content).digest("hex")}.tar`);
}

async function migrate(statements: readonly string[]): Promise<Blob> {
  const client = new PGlite();
  try {
    for (const sql of statements) await client.exec(sql);
    return await client.dumpDataDir("none");
  } finally {
    await client.close();
  }
}

/**
 * Write to a name of this process alone, then rename: a rename is atomic, so another process sees
 * the whole file or none. The file only saves time, so a failed write is a warning, not an error.
 */
async function save(file: string, dump: Blob): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(temporary, new Uint8Array(await dump.arrayBuffer()));
    await rename(temporary, file);
  } catch (error) {
    // biome-ignore lint/suspicious/noConsole: for the test log; no logger runs here
    console.warn(`[test-db] could not save the snapshot: ${error}`);
    await rm(temporary, { force: true }).catch(() => {});
  }
}

/** The package does not export its package.json, so it is found from the entry point. */
function pgliteVersion(): string {
  const entry = createRequire(import.meta.url).resolve("@electric-sql/pglite");
  return JSON.parse(readFileSync(join(dirname(entry), "../package.json"), "utf8")).version;
}
