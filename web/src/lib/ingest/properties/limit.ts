import type { LimitNotice, OrgLimitView } from "@/lib/contracts/entitlements";
import { getLimits, limitNotice } from "@/lib/platform/entitlements";
import type { TraceProperty } from "./store";

/**
 * How many trace properties of its own a project indexes, how many it may, and the notice when it
 * has no room for one more. The settings section, the forms, the actions and the MCP tools all
 * read it here, so they say the same. Standard properties are never counted.
 */

export interface IndexAllowance {
  used: number;
  /** The edition's number, the only cap (`maxIndexedPropertiesPerProject`). */
  limit: number;
  /** What to tell a person; null while there is room. */
  notice: LimitNotice | null;
}

export function indexAllowance(organization: OrgLimitView, used: number): IndexAllowance {
  const asked = getLimits(organization).maxIndexedPropertiesPerProject;
  // Fails closed: a missing limit, or one that is no number, is 0.
  const limit = asked && asked > 0 ? asked : 0;
  const notice =
    used < limit
      ? null
      : limitNotice(organization, "maxIndexedPropertiesPerProject", { limit, used });
  return { used, limit, notice };
}

/** Of a project's properties, those that count: its own, indexed. `countUserIndexed` in SQL. */
export function userIndexedCount(
  properties: readonly Pick<TraceProperty, "source" | "state">[],
): number {
  return properties.filter(({ source, state }) => source === "user" && state === "indexed").length;
}
