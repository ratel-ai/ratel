import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSandboxPrompt, SANDBOX_ADAPTERS_URL } from "../setup-prompt";

const target = {
  projectName: 'Shop "bot"',
  projectId: "4ec8fc19-088e-451b-bfcc-d6330bee81ed",
  ratelUrl: "https://ratel.example",
};

test("the prompt walks the agent through init, the adapter, the fakes, doctor and push", () => {
  const prompt = buildSandboxPrompt(target);
  const order = [
    "1. Run `npx @ratel-ai/cli init`",
    "2. Plug in the adapter",
    "3. Give each tool with a side effect",
    "5. Check it with `npx @ratel-ai/cli doctor`",
    "6. Push it with `npx @ratel-ai/cli push`",
  ].map((step) => prompt.indexOf(step));
  for (const index of order) assert.ok(index >= 0, "each step is there");
  assert.deepEqual(
    [...order].sort((a, b) => a - b),
    order,
    "in this order",
  );
});

test("it names the real server, the project and where the sandbox shows", () => {
  const prompt = buildSandboxPrompt(target);
  assert.match(prompt, /RATEL_BASE_URL=https:\/\/ratel\.example\/api\/v1/);
  assert.match(prompt, /"Shop \\"bot\\""/, "the project name is quoted");
  assert.match(
    prompt,
    /https:\/\/ratel\.example\/project\/4ec8fc19-088e-451b-bfcc-d6330bee81ed\/sandboxes/,
  );
  assert.ok(prompt.includes(SANDBOX_ADAPTERS_URL));
});

test("it never carries a key or a secret value, and says where they go", () => {
  const prompt = buildSandboxPrompt(target);
  assert.doesNotMatch(prompt, /rtl_[a-z0-9]/i);
  assert.match(prompt, /RATEL_API_KEY/);
  assert.match(prompt, /Never ask me to paste/);
  assert.match(prompt, /Secrets of the sandbox/);
});

test("it covers every framework that has an adapter, and the safe default for tools", () => {
  const prompt = buildSandboxPrompt(target);
  for (const framework of [
    "eve",
    "Vercel AI SDK",
    "Mastra",
    "OpenAI Agents",
    "LangGraph",
    "Python",
  ]) {
    assert.ok(prompt.includes(framework), framework);
  }
  assert.match(prompt, /live only for tools that are safe to run for real/);
});
