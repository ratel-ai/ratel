import assert from "node:assert/strict";
import { test } from "node:test";
import { revalidateProjectPages } from "./revalidate";

test("a project-wide change revalidates the console layout, which every project page is under", () => {
  // Next tags each page with the layout of each folder above it, route groups included, so
  // `/(console)/layout` reaches every project page, whatever group holds it.
  const revalidated: unknown[][] = [];
  revalidateProjectPages((...args) => revalidated.push(args));
  assert.deepEqual(revalidated, [["/(console)", "layout"]]);
});
