import assert from "node:assert/strict";
import { test } from "node:test";
import { profileSchema } from "../domain/profile";
import { callRowsOf, chooseImage, profileDraftOf, profileOfDraft, taskRowsOf } from "../forms";

test("a profile goes through its form and stays the same", () => {
  const { hosts, secretNames, ...rest } = profileSchema.parse({
    transport: "stdio",
    dockerfile: "web/Dockerfile",
    buildTarget: "evals",
    port: 3000,
    command: ["node", "server.mjs", "--name=a b"],
    buildContext: ".",
    seedCommand: "node seed.mjs && echo ok",
    env: { MODE: "test", QUERY: "a=b=c", EMPTY: "" },
    secretNames: ["TOKEN_A"],
    tokenSecret: "TOKEN_A",
    disposableData: true,
    agentDate: "2026-12-29",
  });
  const read = profileOfDraft(profileDraftOf({ ...rest, hosts, secretNames }));
  assert.deepEqual(read, { ok: true, value: rest });
});

test("an empty date on the form is no date", () => {
  const draft = profileDraftOf(profileSchema.parse({ transport: "http" }));
  assert.equal(draft.agentDate, "");
  const read = profileOfDraft(draft);
  assert.ok(read.ok);
  assert.equal(read.value.agentDate, null);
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

test("a Dockerfile or a stage that a person chooses brings its port and context, and keeps what they typed", () => {
  const files = [
    {
      path: "web/Dockerfile",
      stages: [
        { name: "app", port: 3000 },
        { name: "admin", port: 4000 },
      ],
      context: { path: ".", certain: true },
    },
    {
      path: "bot/Dockerfile",
      stages: [
        { name: "evals", port: 5000 },
        { name: "last", port: null },
      ],
      context: { path: "bot", certain: true },
    },
  ];
  const draft = profileDraftOf(
    profileSchema.parse({
      transport: "http",
      dockerfile: "web/Dockerfile",
      buildTarget: "app",
      buildContext: ".",
      port: 3000,
      path: "/api/mcp",
    }),
  );
  const image = ({ dockerfile, buildTarget, buildContext, port, path }: typeof draft) =>
    [dockerfile, buildTarget, buildContext, port, path].join(" ");
  assert.equal(
    image(chooseImage(draft, { buildTarget: "admin" }, files)),
    "web/Dockerfile admin . 4000 /api/mcp",
  );
  assert.equal(
    image(chooseImage(draft, { dockerfile: "bot/Dockerfile" }, files)),
    "bot/Dockerfile evals bot 5000 /api/mcp",
  );
  const typed = { ...draft, port: "9999" };
  assert.equal(chooseImage(typed, { buildTarget: "" }, files).port, "9999");
});
