import assert from "node:assert/strict";
import { test } from "node:test";

/**
 * `register.ts` calls each drain step factory while it loads, and the composition registry
 * imports `register.ts`. So a step file whose imports reach the registry is loaded a second time
 * before its own constants exist, and each test that imports it first stops with
 * "Cannot access ... before initialization". Each step file must load alone, before the registry.
 *
 * The files load in turn in one process. A file that reaches the registry fails here whatever its
 * place in the list, because the registry then calls its factory before the file is ready.
 */
const STEP_FILES = [
  "./drain-gate",
  "./routines/system/install",
  "./events/collect",
  "./routines/due",
] as const;

for (const file of STEP_FILES) {
  test(`${file} loads before the composition registry`, async () => {
    await assert.doesNotReject(import(file));
  });
}
