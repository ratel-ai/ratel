import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * The cases of a parity matrix that one test file runs. The files of a matrix are in one folder and
 * CI spreads them over its shards. Each case goes to one file, in turns: a new case needs no change
 * here. A file that is gone fails the others, so its cases are not lost silently.
 */
export function shareOfFile<T>(cases: readonly T[], files: readonly string[], file: string): T[] {
  const index = files.indexOf(basename(file));
  assert.notEqual(index, -1, `${basename(file)} is not in the list: ${files.join(", ")}`);
  const gone = files.filter((name) => !existsSync(join(dirname(file), name)));
  assert.deepEqual(gone, [], `test files of the matrix are gone: ${gone.join(", ")}`);
  return cases.filter((_, at) => at % files.length === index);
}
