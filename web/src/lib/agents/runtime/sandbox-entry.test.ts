import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { createMemoryThreadStore } from "@/lib/agents/threads/test-support";
import { fakes, sandboxToolset } from "../../../../sandbox/project-agent/eval";
import { RECALL_CONTEXT } from "./agent";

/**
 * The Project Agent's sandbox eval entry (`web/sandbox/project-agent`) must stay in step with the
 * agent: each tool that the model gets, and each context function, has a fake in `eval.ts` and a
 * mode in `ratel.yaml`. A new tool without them fails each sandbox run with `no_fake`.
 */

const SANDBOX = join(import.meta.dirname, "../../../../sandbox/project-agent");

async function modelToolNames(): Promise<string[]> {
  const { store } = createMemoryThreadStore();
  const posted = await store.postMessage({
    projectId: "00000000-0000-4000-8000-000000000001",
    organizationId: "00000000-0000-4000-8000-000000000002",
    authorId: "member",
    text: "hello",
  });
  const thread = await store.getThread(posted.threadId);
  assert.ok(thread);
  return Object.keys((await sandboxToolset(thread)).tools);
}

test("each tool of the sandbox and each context function has a fake and a mode in ratel.yaml", async () => {
  const expected = [...(await modelToolNames()), RECALL_CONTEXT].sort();
  const config = parse(readFileSync(join(SANDBOX, "ratel.yaml"), "utf8")) as {
    tools: Record<string, { mode: string }>;
  };

  assert.deepEqual(Object.keys(config.tools).sort(), expected);
  assert.deepEqual(fakes.map((entry) => entry.tool).sort(), expected);
  for (const [name, setting] of Object.entries(config.tools)) {
    assert.equal(setting.mode, "simulated", `${name} reaches the app's database: never live`);
  }
});

test("invoke_tool answers an unknown tool id as the catalog does", async () => {
  const invoke = fakes.find((entry) => entry.tool === "invoke_tool")?.fake as (input: {
    toolId: string;
  }) => { isError?: boolean; error?: string };

  const answer = invoke({ toolId: "made_up_tool" });

  assert.equal(answer.isError, true);
  assert.match(answer.error ?? "", /unknown toolId: made_up_tool/);
});
