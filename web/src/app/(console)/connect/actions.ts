"use server";

import { revalidatePath } from "next/cache";
import { composition } from "@/lib/composition";
import {
  createProjectAndApproveDevice,
  type DecideDeviceState,
  decideConnectDevice,
} from "@/lib/console/connect/console";
import { connectConsoleDeps } from "@/lib/console/connect/wiring";
import { createProjectWithoutKey } from "@/lib/console/onboarding/create-first-project";
import { apiKeyCreationRefusal } from "@/lib/platform/api-key-creation";
import { isDbConfigured } from "@/lib/platform/db/client";
import { checkQuota } from "@/lib/platform/entitlements";
import { featureEnabled } from "@/lib/platform/experimental-features";
import { createProject, listProjectsForOrganization } from "@/lib/platform/projects/queries";
import { getSessionContext } from "@/lib/platform/session";
import { supportSessionActingAs } from "@/lib/platform/support-session";
import { trackProductEvent } from "@/lib/platform/telemetry";

/**
 * /connect: a person approves a device for one of their projects, or denies it. The device then
 * gets the project's ingest key on its next poll (`POST /api/v1/connect/device/token`).
 */
export async function approveDeviceAction(input: {
  userCode: string;
  projectId: string;
}): Promise<DecideDeviceState> {
  if (!isDbConfigured()) return { ok: false, error: "Database not connected." };
  return decideConnectDevice(
    { userCode: input?.userCode, decision: "approve", projectId: input?.projectId },
    connectConsoleDeps(),
  );
}

export async function denyDeviceAction(input: { userCode: string }): Promise<DecideDeviceState> {
  if (!isDbConfigured()) return { ok: false, error: "Database not connected." };
  return decideConnectDevice({ userCode: input?.userCode, decision: "deny" }, connectConsoleDeps());
}

/**
 * /connect with no project for the device yet: a new project in one of the person's organizations,
 * and the device approved for it. The project is made as the console makes one (`create_project`
 * over MCP), without a key: the device gets its key on its next poll.
 */
export async function createProjectAndApproveDeviceAction(input: {
  userCode: string;
  name: string;
  organizationId: string;
}): Promise<DecideDeviceState> {
  if (!isDbConfigured()) return { ok: false, error: "Database not connected." };
  const deps = connectConsoleDeps();
  const decided = await createProjectAndApproveDevice(
    {
      userCode: input?.userCode,
      name: input?.name,
      organizationId: input?.organizationId,
    },
    {
      ...deps,
      organizationEnabled: async (organizationId) => {
        const session = await getSessionContext();
        const member = session?.memberships.some((m) => m.organization.id === organizationId);
        return member === true && featureEnabled("agentConnect", { organizationId });
      },
      createProject: async ({ name, organizationId }) => {
        const renameWorkspace = composition.workspaceName?.rename;
        const created = await createProjectWithoutKey(
          { name, organizationId },
          {
            dbConfigured: isDbConfigured,
            session: async () => (await getSessionContext()) ?? null,
            actingAs: () => supportSessionActingAs(),
            mayCreateProjects: async () =>
              (await composition.session.mayCreateProjects?.()) ?? true,
            listProjects: (id) => listProjectsForOrganization(id),
            createProject: (project) => createProject(project),
            keyCreationRefusal: (id) => apiKeyCreationRefusal(id),
            checkQuota,
            track: trackProductEvent,
            ...(renameWorkspace ? { renameWorkspace } : {}),
          },
        );
        return created.ok ? { ok: true, id: created.id } : created;
      },
    },
  );
  // A new project: the console shell's project lists show it on every page.
  if (decided.ok) revalidatePath("/", "layout");
  return decided;
}
