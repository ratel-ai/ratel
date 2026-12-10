// The runner only picks up `.ts`, so the view is built with createElement.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AgentTab } from "@/components/console/agent/AgentTab";
import { resolveConfig } from "@/config";
import { agentModelNotice } from "@/lib/agents/config";

/**
 * The Agent page with no model for the agents: it says so above the chat before any message,
 * instead of the run failing once a message is sent.
 */
function render(notice: ReturnType<typeof agentModelNotice>): string {
  return renderToStaticMarkup(
    createElement(AgentTab, {
      projectId: "p-1",
      projectName: "Support agent",
      viewerId: "user-1",
      sections: [],
      threads: [],
      opened: null,
      cardThreadIds: [],
      modelNotice: notice,
    }),
  );
}

test("with no model, the empty Agent page shows the notice and what to set", () => {
  const html = render(agentModelNotice(resolveConfig()));
  assert.match(html, /The agent has no model/);
  assert.match(html, /ANTHROPIC_API_KEY/);
  assert.match(html, /ANTHROPIC_BACKEND=bedrock/);
  assert.match(html, /Other MODEL_PROVIDER vendors do not run the agent\./);
  assert.match(html, /role="note"/, "a note, not an error: nothing failed yet");
});

test("with a model, the Agent page shows no notice", () => {
  const html = render(agentModelNotice(resolveConfig({ env: { ANTHROPIC_API_KEY: "sk-test" } })));
  assert.doesNotMatch(html, /The agent has no model/);
  assert.match(html, /Ask the project agent/);
});
