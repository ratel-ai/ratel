import assert from "node:assert/strict";
import { test } from "node:test";
import { profileSchema } from "../domain/profile";
import { callRowsOf, profileDraftOf, profileOfDraft, taskRowsOf } from "../forms";

test("a profile goes through its form and stays the same", () => {
  const { hosts, secretNames, ...rest } = profileSchema.parse({
    transport: "stdio",
    port: 3000,
    command: ["node", "server.mjs", "--name=a b"],
    buildContext: ".",
    seedCommand: "node seed.mjs && echo ok",
    env: { MODE: "test", QUERY: "a=b=c", EMPTY: "" },
    secretNames: ["TOKEN_A"],
    tokenSecret: "TOKEN_A",
    disposableData: true,
  });
  const read = profileOfDraft(profileDraftOf({ ...rest, hosts, secretNames }));
  assert.deepEqual(read, { ok: true, value: rest });
});

test("a wrong line or wrong arguments say which one is wrong", () => {
  const draft = profileDraftOf(profileSchema.parse({ transport: "http" }));
  const bad = profileOfDraft({ ...draft, env: "A=1\nB" });
  assert.ok(!bad.ok);
  assert.match(bad.error, /"B"/);
  for (const [call, message] of [
    [{ name: "one", tool: "", args: "" }, /one: choose a tool/],
    [{ name: "", tool: "t", args: "{" }, /Call 1: the arguments are not JSON/],
    [{ name: "one", tool: "t", args: "[1]" }, /a JSON object/],
  ] as const) {
    const rows = callRowsOf([call]);
    assert.ok(!rows.ok);
    assert.match(rows.error, message);
  }
  assert.equal(taskRowsOf([{ name: "", request: " ", expected: "" }]).ok, false);
  assert.deepEqual(taskRowsOf([{ name: "", request: " Where is A1? ", expected: "" }]), {
    ok: true,
    value: [{ name: "Task 1", input: "Where is A1?", expectedOutput: null }],
  });
  assert.deepEqual(callRowsOf([{ name: "", tool: "t", args: "" }]), {
    ok: true,
    value: [{ name: "Call 1", input: { tool: "t", arguments: {} } }],
  });
});
