import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { shareOfFile } from "./parity-files";

const FILES = ["a.test.ts", "b.test.ts", "c.test.ts"];

test("the files share every case, each one once, and about the same number of them", (t) => {
  const folder = folderWith(t, FILES);
  const cases = Array.from({ length: 23 }, (_, index) => `case ${index}`);
  const shares = FILES.map((file) => shareOfFile(cases, FILES, join(folder, file)));
  assert.deepEqual(shares.flat().sort(), [...cases].sort());
  assert.deepEqual(
    shares.map((share) => share.length),
    [8, 8, 7],
  );
});

test("a file of the list that is gone fails the others, so no case is lost silently", (t) => {
  const folder = folderWith(t, ["a.test.ts", "b.test.ts"]);
  assert.throws(() => shareOfFile([1, 2, 3], FILES, join(folder, "a.test.ts")), /c\.test\.ts/);
});

test("a file that the list does not name has no share", (t) => {
  const folder = folderWith(t, [...FILES, "d.test.ts"]);
  assert.throws(() => shareOfFile([1, 2, 3], FILES, join(folder, "d.test.ts")), /d\.test\.ts/);
});

function folderWith(t: { after(done: () => void): void }, files: string[]): string {
  const folder = mkdtempSync(join(tmpdir(), "parity-files-"));
  t.after(() => rmSync(folder, { recursive: true }));
  for (const file of files) writeFileSync(join(folder, file), "");
  return folder;
}
