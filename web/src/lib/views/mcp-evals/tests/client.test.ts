import assert from "node:assert/strict";
import { test } from "node:test";
import { inspect } from "node:util";
import type { VmSession } from "../../sandboxes/vm-session";
import { connectServer, ServerFailure } from "../server/client";
import { redactionOf } from "../server/redaction";

const SECRET = 'sk-Eval"42/?>secret';
const HIDDEN = redactionOf([SECRET]);
const NONE = redactionOf([]);

type Envelope = { status: number; message?: unknown; text?: string };

/** A VM whose gateway gives these answers, by the method of the message. */
function vmOf(answers: Record<string, (id: unknown, params: never) => Envelope>) {
  const exec = async ({ stdin }: { stdin?: unknown }) => {
    const { id, method, params } = JSON.parse(String(stdin));
    const initialize = (): Envelope => ({
      status: 200,
      message: {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: params.protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: "s", version: "1" },
        },
      },
    });
    const answer =
      answers[method] ?? (method === "initialize" ? initialize : () => ({ status: 202 }));
    return { exitCode: 0, stdout: JSON.stringify(answer(id, params as never)), stderr: "" };
  };
  return { exec } as unknown as VmSession;
}
const result = (id: unknown, value: unknown): Envelope => ({
  status: 200,
  message: { jsonrpc: "2.0", id, result: value },
});

test("a server that repeats its token in an HTTP error does not show it", async () => {
  const login = vmOf({ initialize: () => ({ status: 401, text: `bad token ${SECRET}` }) });
  await assert.rejects(connectServer(login, { port: 1 }, HIDDEN), (error) => {
    assert.ok(error instanceof ServerFailure);
    assert.match(error.message, /bad token \[redacted\]/);
    // All that a logger could write: the stack, and no cause.
    assert.ok(!inspect(error, { depth: 9 }).includes("sk-Eval"));
    return true;
  });
  const broken = vmOf({ "tools/call": () => ({ status: 500, text: `crash ${SECRET}` }) });
  const client = await connectServer(broken, { port: 1 }, HIDDEN);
  const answer = await client.call("any", {});
  assert.equal(answer.isError, true);
  assert.match(answer.error ?? "", /crash \[redacted\]/);
});

test("a failure of the VM is no failure of the server", async () => {
  const vm = vmOf({});
  const client = await connectServer(vm, { port: 1 }, NONE);
  const gone = new Error("the VM is gone");
  vm.exec = async () => {
    throw gone;
  };
  await assert.rejects(client.call("any", {}), gone);
  await assert.rejects(client.tools(), gone);

  const quiet = vmOf({});
  const other = await connectServer(quiet, { port: 1 }, NONE);
  quiet.exec = async () => ({ exitCode: 52, stdout: "", stderr: "empty reply" }) as never;
  await assert.rejects(other.call("any", {}), /gateway of the server gave no answer/);
});

test("a secret goes from each text, key and name, also when it is encoded", async () => {
  const bytes = Buffer.from(SECRET);
  const shown = [
    SECRET,
    JSON.stringify(SECRET),
    encodeURIComponent(SECRET),
    bytes.toString("hex"),
    ...["", "x", "xy"].flatMap((before) => {
      const joined = Buffer.concat([Buffer.from(before), bytes, Buffer.from("tail")]);
      return [joined.toString("base64"), joined.toString("base64url")];
    }),
    // Postgres takes the NUL out, so the redaction must do it first.
    SECRET.replace("E", "E\0"),
  ];
  for (const text of shown) {
    const redacted = JSON.stringify(HIDDEN.deep({ [text]: [text] }));
    assert.equal(redacted.split("[redacted]").length, 3, text);
  }
  const vm = vmOf({
    "tools/list": (id) =>
      result(id, { tools: [{ name: `t-${SECRET}`, inputSchema: { type: "object" } }] }),
  });
  const [tool] = await (await connectServer(vm, { port: 1 }, HIDDEN)).tools();
  assert.equal(tool?.name, "t-[redacted]");
});

test("two entries with one name are one tool, read-only when both say so", async () => {
  const entry = (name: string, readOnlyHint?: boolean) => ({
    name,
    inputSchema: { type: "object" },
    annotations: { readOnlyHint },
  });
  const vm = vmOf({
    "tools/list": (id) =>
      result(id, { tools: [entry("wipe", true), entry("wipe"), entry("read", true)] }),
  });
  const tools = await (await connectServer(vm, { port: 1 }, NONE)).tools();
  assert.deepEqual(
    tools.map(({ name, readOnly }) => [name, readOnly]),
    [
      ["wipe", false],
      ["read", true],
    ],
  );
});

test("a list of tools with no end of text stops", async () => {
  const description = "x".repeat(7_000);
  const tools = Array.from({ length: 200 }, (_, n) => ({
    name: `t${n}`,
    description,
    inputSchema: { type: "object" },
  }));
  const vm = vmOf({ "tools/list": (id) => result(id, { tools }) });
  const client = await connectServer(vm, { port: 1 }, NONE);
  await assert.rejects(client.tools(), /more than 1 MiB/);
});

test("many short texts and many secrets do not hold the worker", () => {
  const secrets = Array.from({ length: 100 }, (_, n) => `secret-value-${n}`);
  const value = Array.from({ length: 200_000 }, (_, n) => `t${n}`);
  const { deep } = redactionOf(secrets);
  const startedAt = performance.now();
  assert.deepEqual(deep([...value, "secret-value-42!"]), [...value, "[redacted]!"]);
  // One expression takes some 20 ms. A pass for each secret takes more than 10 s.
  assert.ok(performance.now() - startedAt < 3_000);
});

test("a long secret goes whole, and a crafted one does not hold the worker", () => {
  const long = `start-${"k".repeat(5_000)}-end`;
  assert.equal(
    redactionOf([long, "start-k"]).text(`<${long}> <start-k>`),
    "<[redacted]> <[redacted]>",
  );
  const crafted = `${"a".repeat(500)}b0${"a".repeat(15_000)}`;
  const { text } = redactionOf([crafted]);
  const startedAt = performance.now();
  text("a".repeat(1024 * 1024));
  assert.equal(text(`x${crafted}y`), "x[redacted]y");
  assert.ok(performance.now() - startedAt < 3_000);
});
