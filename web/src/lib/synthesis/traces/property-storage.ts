import type { TracePropertyActionDeps } from "@/lib/ingest/properties/actions";
import { enqueuePropertyFill } from "@/lib/ingest/properties/fill";
import { indexAllowance } from "@/lib/ingest/properties/limit";
import {
  clearIndexedAt,
  countUserIndexed,
  findTraceProperty,
  setTracePropertyState,
} from "@/lib/ingest/properties/store";
import { scheduleProjectDrain } from "@/lib/jobs/route-helpers";
import { getDb } from "@/lib/platform/db/client";
import { erasePropertyValues } from "./property-values";

/**
 * What `changeTraceProperty` stands on besides the access checks: the limit, the keys, the
 * erase and the fill. One for the console's server action and the MCP tool, so both do the same.
 */
export function tracePropertyStorage(
  db: ReturnType<typeof getDb> = getDb(),
  drain: (projectId: string) => void = scheduleProjectDrain,
): Pick<TracePropertyActionDeps, "allowance" | "find" | "setState" | "erase" | "fill"> {
  return {
    allowance: async (projectId, organization) =>
      indexAllowance(organization, await countUserIndexed(projectId, db)),
    find: (projectId, name) => findTraceProperty(projectId, name, db),
    setState: (projectId, name, state) => setTracePropertyState(projectId, name, state, db),
    erase: async (projectId, name) => {
      const erased = await erasePropertyValues(db, projectId, name);
      await clearIndexedAt(projectId, name, db);
      return erased;
    },
    fill: async (projectId, names) => {
      await enqueuePropertyFill(projectId, names, db);
      drain(projectId);
    },
  };
}
