import { composition } from "@/lib/composition/ports";
import { getDb } from "@/lib/platform/db/client";
import { recordModelCall } from "@/lib/platform/model-call";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { usageLimits } from "@/lib/platform/usage-limits";
import { createDrizzleRunStore } from "@/lib/views/sandboxes/adapters/drizzle-run-store";
import { createDrizzleDailySpend } from "../budget/daily-spend";
import { repositoriesEnabledForProject, repositoriesOffForAll } from "../gate";
import { ratelCloudServicesFor } from "../ratel-cloud/wiring";
import { createDrizzleSimulatorStore, recordingStore } from "./adapters/drizzle-store";
import type { SimulateApiDeps } from "./api";
import { createRecordingRedactor } from "./domain/redact";
import type { RecordDeps } from "./record";

/** The simulate route over the real database, flag, usage limits and the edition's simulator model. */
export function simulateApiDeps(): SimulateApiDeps {
  const db = getDb();
  return {
    offForAll: () => repositoriesOffForAll(),
    enabled: (projectId) => repositoriesEnabledForProject(projectId),
    runOfToken: (hash) => createDrizzleRunStore(db).findByTokenHash(hash),
    organizationOf: async (projectId) => (await getOrganizationByProjectId(projectId))?.id ?? null,
    modelOf: async (projectId) =>
      composition.simulatorModel ?? (await ratelCloudServicesFor(projectId)).simulator,
    simulate: {
      store: createDrizzleSimulatorStore(db),
      model: composition.simulatorModel ?? null,
      limits: usageLimits(),
      spend: createDrizzleDailySpend(db, "tool_simulator"),
      redactor: createRecordingRedactor(),
      recordModelCall,
      now: () => new Date(),
    },
  };
}

/** The drain step `tool_recordings` over the real database and flag. */
export function recordDeps(): RecordDeps {
  return {
    ...recordingStore(getDb()),
    enabled: (projectId) => repositoriesEnabledForProject(projectId),
    redactor: createRecordingRedactor(),
    now: () => new Date(),
  };
}
