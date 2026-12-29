import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import ts from "typescript";
import { playbookSnippets } from "@/components/console/harness/playbook-snippets";

const PROMPT = "You are a support agent.";

test("the TypeScript snippet adds the playbook, and without one it keeps the prompt", async () => {
  let answer: { status: number; body: string } = { status: 200, body: "" };
  let sentKey: string | undefined;
  const server = createServer((request, response) => {
    sentKey = request.headers.authorization;
    response.writeHead(answer.status, { "content-type": "application/json" }).end(answer.body);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/agent-config`;
  const sample = playbookSnippets(url).find(({ label }) => label === "TypeScript");
  assert.ok(sample);
  const { outputText: code } = ts.transpileModule(sample.code, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  });
  const run = new Function(
    "SYSTEM_PROMPT",
    "process",
    `return (async () => { ${code}\nreturn system; })();`,
  ) as (prompt: string, process: object) => Promise<string>;
  const system = (status: number, body: object | string) => {
    answer = { status, body: typeof body === "string" ? body : JSON.stringify(body) };
    return run(PROMPT, { env: { RATEL_API_KEY: "test" } });
  };
  try {
    const playbook = { version: 1, text: "## Playbook\n\n- Say the date.\n" };
    assert.equal(await system(200, { prompts: [], playbook }), `${PROMPT}\n\n${playbook.text}`);
    assert.equal(sentKey, "Bearer test");
    assert.equal(await system(200, { prompts: [] }), PROMPT);
    assert.equal(await system(503, { error: {} }), PROMPT);
    assert.equal(await system(200, "not json"), PROMPT);
  } finally {
    server.close();
  }
  assert.equal(await system(200, {}), PROMPT);
});
