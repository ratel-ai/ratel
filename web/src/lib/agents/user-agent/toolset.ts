import type { RequestDeps } from "@/lib/agents/requests/protocol";
import type { ThreadStore } from "@/lib/agents/threads/store";
import type { AgentThread } from "@/lib/agents/threads/types";
import { withRequestTools } from "@/lib/agents/tools/requests";
import { type RoutineToolsContext, withRoutineTools } from "@/lib/agents/tools/routines";
import {
  type AgentToolset,
  type AgentToolsetDeps,
  buildAgentToolset,
  defaultToolsetDeps,
} from "@/lib/agents/tools/toolset";
import { withTextOf } from "@/lib/contracts/self-telemetry";
import { type DispatchDeps, dispatchOperation, type ProjectOwnerLookup } from "@/lib/mcp/dispatch";
import type { WorkedOrganization } from "./billing";
import { organizationIdsOf, type UserAgentIdentity, userAgentAuth } from "./identity";

/**
 * The User Agent's tools (spec 3.2): the MCP operations as its user would call them (the `oauth`
 * identity with the user's memberships; every project a call names is checked against them, as
 * on the MCP endpoint), `ask_project_agent` to the projects of those organizations, and
 * `create_requested_routine` for the user's own routines. Each call that reaches a project
 * notes its organization, which the run's usage is billed to.
 */

export type UserAgentToolsetInput = {
  thread: AgentThread;
  identity: UserAgentIdentity;
  threads: Pick<ThreadStore, "listMessages">;
  routines: RoutineToolsContext["routines"];
  requests: RequestDeps;
  projectOwner: ProjectOwnerLookup;
  worked: WorkedOrganization;
  /** Whether an organization is on hold; the platform's by default (tests stub it). */
  onHold?: DispatchDeps["onHold"];
};

export async function buildUserAgentToolset(
  input: UserAgentToolsetInput,
  deps: Partial<Omit<AgentToolsetDeps, "dispatch">> = {},
): Promise<AgentToolset> {
  const { identity, worked } = input;
  const organizationIds = organizationIdsOf(identity);
  const reached = async (projectId: string) => {
    const owner = await input.projectOwner(projectId);
    if (owner && organizationIds.includes(owner.organizationId)) {
      worked.note(owner.organizationId, projectId);
    }
    return owner;
  };
  // The thread can hold words of each of the user's organizations, so each call's text is of all.
  const dispatch: AgentToolsetDeps["dispatch"] = (operationId, args, { registry, auth }) =>
    withTextOf(organizationIds, () =>
      dispatchOperation(operationId, args, {
        registry,
        auth,
        projectOwner: reached,
        ...(input.onHold ? { onHold: input.onHold } : {}),
      }),
    );
  const base = await buildAgentToolset(
    { auth: userAgentAuth(identity) },
    { ...defaultToolsetDeps, ...deps, dispatch },
  );
  const withRoutines = withRoutineTools(base, {
    thread: input.thread,
    threads: input.threads,
    routines: input.routines,
  });
  return withRequestTools(
    withRoutines,
    {
      thread: input.thread,
      sender: async () => ({
        agent: "user",
        userId: identity.userId,
        name: identity.name,
        organizationIds,
      }),
      deps: {
        ...input.requests,
        projectOrganization: async (projectId) =>
          (await reached(projectId))?.organizationId ?? null,
      },
    },
    "user",
  );
}
