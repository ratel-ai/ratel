import assert from "node:assert/strict";
import { test } from "node:test";
import type { CreateProjectState } from "./actions";
import { submitProject } from "./submit-project";

const MADE: CreateProjectState = {
  ok: true,
  id: "p1",
  name: "support",
  slug: "support",
  apiKey: "key-of-the-test",
  keyRevealable: false,
};

function page(create: () => Promise<CreateProjectState>, here = true) {
  const did: string[] = [];
  return {
    did,
    submit: () =>
      submitProject(new FormData(), {
        create,
        keep: (id, { apiKey }) => did.push(`keep ${id} ${apiKey}`),
        isHere: () => here,
        open: (id) => did.push(`open ${id}`),
      }),
  };
}

test("a project that is made keeps its key for the traces card, then opens", async () => {
  const { did, submit } = page(async () => MADE);
  assert.deepEqual(await submit(), MADE);
  assert.deepEqual(did, ["keep p1 key-of-the-test", "open p1"]);
});

test("a person who left the page is not taken to the project, and its key is kept", async () => {
  const { did, submit } = page(async () => MADE, false);
  await submit();
  assert.deepEqual(did, ["keep p1 key-of-the-test"]);
});

test("a refusal opens nothing", async () => {
  const refusal: CreateProjectState = { ok: false, error: "No." };
  const { did, submit } = page(async () => refusal);
  assert.deepEqual(await submit(), refusal);
  assert.deepEqual(did, []);
});

test("a network failure is an error of the form, as in the other actions of the setup", async () => {
  const { did, submit } = page(() => Promise.reject(new TypeError("Failed to fetch")));
  assert.deepEqual(await submit(), { ok: false, error: "The network failed. Try again." });
  assert.deepEqual(did, []);
});
