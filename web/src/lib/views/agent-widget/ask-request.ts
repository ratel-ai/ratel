/**
 * Hand a question to the floating agent from another part of the page (the tour's last step):
 * the agent's box opens with the question in it, not sent. The member sends it, so nothing that
 * calls this spends a model call. `FloatingAgent` listens; without it (no project) nothing opens.
 */

export const AGENT_ASK_EVENT = "ratel:agent-ask";

export type AgentAskDetail = { draft: string };

export function requestAgentAsk(draft: string): void {
  window.dispatchEvent(new CustomEvent<AgentAskDetail>(AGENT_ASK_EVENT, { detail: { draft } }));
}
