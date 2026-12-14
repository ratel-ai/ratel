import { defaultAgentConfigActionDeps } from "@/lib/catalog/agent-config/actions";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import type { AgentConfigApiDeps } from "./console-api";

/** The Prompts and Models session routes over the real session and database. On for every project. */
export const agentConfigApiDeps: AgentConfigApiDeps = {
  getSession: getSessionContext,
  findProjectScope,
  enabled: async () => true,
  isRestricted: isRestrictedBySupportSession,
  actions: () => defaultAgentConfigActionDeps,
};
