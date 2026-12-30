import type { MemberAccessDeps } from "@/lib/console/scope/member-access";
import { findProjectScope } from "@/lib/console/scope/project-scope";
import { getDb } from "@/lib/platform/db/client";
import { getSessionContext } from "@/lib/platform/session";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { trackServerEvent } from "@/lib/platform/telemetry";
import { listSandboxVersions } from "@/lib/views/sandboxes";
import { contentOptIn } from "@/lib/views/session-replay/runs";
import { createDrizzleCaseStore } from "./adapters/drizzle-case-store";
import { createDrizzleDatasetStore } from "./adapters/drizzle-dataset-store";
import { createDrizzleEvalStore } from "./adapters/drizzle-eval-store";
import { createTaskLinks } from "./adapters/task-links";
import type { CasesApiDeps } from "./cases-api";
import { evalsEnabledForProject } from "./gate";
import { loadTurnContent } from "./turn-content";

/** The session routes over the real session and database. */
export const evalsAccess: MemberAccessDeps = {
  getSession: getSessionContext,
  findProjectScope,
  enabled: (projectId) => evalsEnabledForProject(projectId),
  isRestricted: isRestrictedBySupportSession,
};

export const casesApiDeps: CasesApiDeps = {
  ...evalsAccess,
  cases: () => createDrizzleCaseStore(getDb()),
  evals: () => createDrizzleEvalStore(getDb()),
  taskLinks: () => createTaskLinks(),
  datasets: () => createDrizzleDatasetStore(getDb()),
  readContent: (projectId) => contentOptIn(projectId),
  loadTurn: loadTurnContent,
  readOnlyTools,
  track: ({ name, ...fields }, { externalId, projectId, organizationId }) =>
    trackServerEvent(
      name,
      { externalId, projectId, orgId: organizationId },
      { object_action: name, surface: "console", ...fields },
    ),
  now: () => new Date(),
};

/**
 * A tool that the newest version of any sandbox declares with side effects is not read-only. A
 * version of a pull request counts only when its sandbox has no other one: its code is not merged.
 */
export async function readOnlyTools(projectId: string): Promise<ReadonlySet<string>> {
  const newest = new Map<string, boolean>();
  const seen = new Set<string>();
  const versions = await listSandboxVersions(projectId, 100);
  const merged = versions.filter(({ onlyById }) => !onlyById);
  for (const { sandboxId, tools } of [...merged, ...versions]) {
    if (seen.has(sandboxId)) continue;
    seen.add(sandboxId);
    for (const { name, sideEffect } of tools) {
      newest.set(name, (newest.get(name) ?? false) || sideEffect);
    }
  }
  return new Set([...newest].flatMap(([name, sideEffect]) => (sideEffect ? [] : [name])));
}
