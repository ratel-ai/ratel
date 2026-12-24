import assert from "node:assert/strict";
import { test } from "node:test";
import { agentSetupPrompt } from "./agent-setup-prompt";

test("the prompt runs connect, adds the MCP server, asks for a restart, then walks onboarding_status", () => {
  const prompt = agentSetupPrompt("https://app.ratel.sh");
  const lines = prompt.split("\n");
  assert.equal(lines.length, 5);
  assert.match(lines[1] ?? "", /`npx -y @ratel-ai\/cli@latest connect`/);
  assert.ok(
    lines[2]?.includes("`claude mcp add --transport http ratel https://app.ratel.sh/api/mcp`"),
  );
  assert.ok(lines[2]?.includes("`codex mcp add ratel --url https://app.ratel.sh/api/mcp`"));
  assert.match(lines[3] ?? "", /restart/);
  assert.ok(lines[3]?.includes("`claude --continue`"));
  assert.match(lines[4] ?? "", /onboarding_status/);
  assert.doesNotMatch(prompt, /cli@latest mcp add/);
  assert.doesNotMatch(lines[1] ?? "", /--url/, "app.ratel.sh is the CLI's default");
  assert.match(prompt, /Never print the key/);
});

test("another Ratel is named in connect and in the MCP address", () => {
  const prompt = agentSetupPrompt("https://ratel.acme.dev/");
  assert.ok(prompt.includes("`npx -y @ratel-ai/cli@latest connect --url https://ratel.acme.dev`"));
  assert.ok(
    prompt.includes("`claude mcp add --transport http ratel https://ratel.acme.dev/api/mcp`"),
  );
  assert.ok(prompt.includes("`codex mcp add ratel --url https://ratel.acme.dev/api/mcp`"));
  assert.doesNotMatch(prompt, /app\.ratel\.sh/);
});
