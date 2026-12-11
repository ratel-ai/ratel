"use server";

import { findProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import { getLogger } from "@/lib/platform/logger";
import { RQL_LIMITS } from "@/lib/synthesis/rql/compile";
import { ATTRIBUTE_KEY_LIMITS, listAttributeKeys } from "@/lib/synthesis/traces/attribute-keys";

/**
 * The span attribute keys that the RQL field offers inside `attributes['`: the same read as the
 * `list_attribute_keys` MCP operation, over the longest RQL window. The read is bounded (the newest
 * spans of the project only, under a timeout), and the field asks for it only once a person types
 * `attributes['`. No keys when the read fails: the field then offers none.
 */

const logger = getLogger("dashboards/attribute-key-actions");

export async function listAttributeKeysAction(projectId: string): Promise<{ keys: string[] }> {
  if (!isDbConfigured()) return { keys: [] };
  const scope = await findProjectScope(projectId);
  if (!scope) return { keys: [] };
  const until = new Date();
  const since = new Date(until.getTime() - RQL_LIMITS.maxWindowDays * 24 * 60 * 60 * 1000);
  try {
    const found = await withStatementTimeout(
      (db) =>
        listAttributeKeys(scope.project.id, { since, until }, db, {
          keys: ATTRIBUTE_KEY_LIMITS.maxKeys,
        }),
      { operation: "rql_field_attribute_keys", timeoutMs: ATTRIBUTE_KEY_LIMITS.timeoutMs },
    );
    return { keys: found.keys.map(({ key }) => key) };
  } catch (err) {
    logger.warn({ err }, "attribute keys read failed");
    return { keys: [] };
  }
}
