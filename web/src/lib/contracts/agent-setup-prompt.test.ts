import assert from "node:assert/strict";
import { test } from "node:test";
import { agentSetupPrompt } from "./agent-setup-prompt";

test("the prompt runs connect, adds the MCP server, then walks onboarding_status", () => {
  const prompt = agentSetupPrompt("https://app.ratel.sh");
  const lines = prompt.split("\n");
  assert.equal(lines.length, 4);
  assert.match(lines[1] ?? "", /`npx -y @ratel-ai\/cli@latest connect`/);
  assert.match(lines[2] ?? "", /`npx -y @ratel-ai\/cli@latest mcp add`/);
  assert.match(lines[3] ?? "", /onboarding_status/);
  assert.doesNotMatch(prompt, /--url/, "app.ratel.sh is the CLI's default");
  assert.match(prompt, /Never print the key/);
});

test("another Ratel is named in both commands", () => {
  const prompt = agentSetupPrompt("https://ratel.acme.dev/");
  assert.match(prompt, /`npx -y @ratel-ai\/cli@latest connect --url https:\/\/ratel\.acme\.dev`/);
  assert.match(prompt, /`npx -y @ratel-ai\/cli@latest mcp add --url https:\/\/ratel\.acme\.dev`/);
});
