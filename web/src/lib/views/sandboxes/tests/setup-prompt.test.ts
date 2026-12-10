import assert from "node:assert/strict";
import { test } from "node:test";
import { LIFT_RECIPE_STEPS } from "@/lib/views/evals/lift-recipe";
import { FRAMEWORK_ADAPTERS, OTHER_AGENTS } from "../framework-adapters";
import {
  buildSandboxPrompt,
  SANDBOX_ADAPTERS_URL,
  setupPrompt,
  setupPromptFor,
} from "../setup-prompt";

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

test("the push key has only the scopes a push needs, never full access", () => {
  const prompt = buildSandboxPrompt(target);
  assert.doesNotMatch(prompt, /full access/);
  assert.match(
    prompt,
    /only the scopes Read sandboxes \(sandboxes:read\) and Push sandboxes \(sandboxes:write\)/,
  );
});

test("it covers every framework that has an adapter, and the safe default for tools", () => {
  const prompt = buildSandboxPrompt(target);
  for (const adapter of FRAMEWORK_ADAPTERS) {
    assert.ok(prompt.includes(adapter.name), adapter.name);
    if (adapter.kind !== "eve") assert.ok(prompt.includes(adapter.package), adapter.package);
    if (adapter.module) assert.ok(prompt.includes(adapter.module), adapter.module);
  }
  for (const other of OTHER_AGENTS) assert.ok(prompt.includes(other.name), other.name);
  for (const name of [
    "Claude Agent SDK (@ratel-ai/claude-agent-sdk)",
    "Pydantic AI (ratel-ai-pydantic-ai, module ratel_ai_pydantic_ai)",
    "LangGraph (Python) (ratel-ai-langgraph, module ratel_ai_langgraph)",
    "OpenAI Agents (Python) (ratel-ai-openai-agents, module ratel_ai_openai_agents)",
    "Claude Agent SDK (Python) (ratel-ai-claude-agent-sdk, module ratel_claude_agent_sdk)",
  ]) {
    assert.ok(prompt.includes(name), name);
  }
  assert.match(
    prompt,
    /`serve\(createAgent\(deps\), \{ fakes \}\)` from the package of the adapter/,
  );
  assert.match(
    prompt,
    /`serve\(create_agent\(deps\), fakes=\[\.\.\.\]\)` from the module of the adapter/,
  );
  assert.doesNotMatch(
    prompt,
    /sandboxTools|@ratel-ai\/(vercel-ai-sdk|mastra|openai-agents|langgraph)\/serve/,
    "no adapter API that is gone",
  );
  assert.match(prompt, /live only for tools that are safe to run for real/);
});

test("one fake shape, as ADR 0021 and the lift recipe say: the tool object, by name only for tools the code does not hold", () => {
  const prompt = buildSandboxPrompt(target);
  // The factory takes its dependencies, in TypeScript and in Python, as in the lift recipe.
  assert.doesNotMatch(prompt, /createAgent\(\)|create_agent\(\)/);
  for (const entry of [
    "serve(createAgent(deps), { fakes })",
    "serve(create_agent(deps), fakes=[...])",
  ]) {
    assert.ok(prompt.includes(entry), entry);
  }
  assert.ok(LIFT_RECIPE_STEPS.includes("serve(createAgent(deps), { fakes })"));
  // No adapter line names a fake by a string per tool.
  assert.doesNotMatch(prompt, /`fake\("tool", fn\)` per tool/);
  const adapterLines = prompt
    .split("\n")
    .filter((line) => /ratel\.serve\.ts calls|ratel_entry\.py calls/.test(line));
  assert.equal(adapterLines.length, 2);
  for (const line of adapterLines) {
    assert.match(line, /`fake\(tool, fn\)` per tool, with the tool object itself/);
    assert.match(line, /`fake\("name", fn\)` only for an MCP tool or a context function/);
  }
});

test("both variants share the steps: init, the adapter, the fakes, ratel.yaml and doctor", () => {
  const push = buildSandboxPrompt(target);
  const repository = setupPromptFor("agents/support") ?? "";
  const shared = [
    "2. Plug in the adapter of the framework:",
    "3. Give each tool with a side effect",
    "4. In ratel.yaml, make input.example a real request",
    "5. Check it with `npx @ratel-ai/cli doctor`",
  ];
  for (const step of shared) {
    const line = push.split("\n").find((l) => l.startsWith(step));
    assert.ok(line, step);
    assert.ok(repository.includes(line), `the repository prompt has the same line: ${step}`);
  }
  assert.equal(setupPrompt({ variant: "push", ...target }), push);
  assert.equal(setupPrompt({ variant: "repository", folder: "agents/support" }), repository);
});

test("the repository variant runs init in the folder, adds the workflow and opens a pull request", () => {
  const prompt = setupPromptFor("agents/support") ?? "";
  assert.equal(prompt.includes("{{"), false);
  assert.match(prompt, /1\. Run `npx @ratel-ai\/cli init` in the folder `agents\/support`/);
  assert.match(prompt, /init --ci -f "agents\/support\/ratel\.yaml"/);
  assert.match(prompt, /run --local -f "agents\/support\/ratel\.yaml"/);
  assert.match(prompt, /open a pull request/);
  assert.match(prompt, /secret RATEL_API_KEY of the repository/);
  assert.doesNotMatch(prompt, /ratel\/cli push/, "the workflow pushes, not the agent");
  assert.doesNotMatch(prompt, /RATEL_BASE_URL/);
  assert.match(setupPromptFor(".") ?? "", /init --ci -f "\.\/ratel\.yaml"/);
});

test("the repository variant refuses a folder that could break out of a shell command", () => {
  assert.equal(setupPromptFor("a$(id)"), null);
  assert.equal(setupPromptFor("a$&b"), null);
  assert.equal(setupPromptFor('a"b'), null);
});
