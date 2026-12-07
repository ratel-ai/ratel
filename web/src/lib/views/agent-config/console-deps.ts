import { defaultAgentConfigActionDeps } from "@/lib/catalog/agent-config/actions";
import { agentConfigEnabledForProject } from "@/lib/catalog/agent-config/gate";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import type { AgentConfigApiDeps } from "./console-api";

/** The Prompts and Models session routes over the real session, switch and database. */
export const agentConfigApiDeps: AgentConfigApiDeps = {
  getSession: getSessionContext,
  findProjectScope,
  enabled: (projectId) => agentConfigEnabledForProject(projectId),
  isRestricted: isRestrictedBySupportSession,
  actions: () => defaultAgentConfigActionDeps,
};
