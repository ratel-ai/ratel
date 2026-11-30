import { createDrizzleThreadStore } from "@/lib/agents/threads/store";
import { scheduleProjectDrain } from "@/lib/jobs/route-helpers";
import { getDb } from "@/lib/platform/db/client";
import { getUserMemberships } from "@/lib/platform/organizations";
import { getProjectById } from "@/lib/platform/projects/queries";
import type { RequestDeps } from "./protocol";
import { createDrizzleRequestStore } from "./store";

/** The protocol on the database: the stores, the projects' organizations, the edition's memberships. */
export function requestDeps(db = getDb()): RequestDeps {
  return {
    requests: createDrizzleRequestStore(db),
    threads: createDrizzleThreadStore(db),
    projectOrganization: async (projectId) =>
      (await getProjectById(projectId))?.organizationId ?? null,
    isMember: async (userId, organizationId) =>
      (await getUserMemberships(userId)).some(
        (membership) => membership.organization.id === organizationId,
      ),
    now: () => new Date(),
    scheduleRun: (projectId) => scheduleProjectDrain(projectId),
  };
}
