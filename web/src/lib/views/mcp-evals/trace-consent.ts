import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { getDb } from "@/lib/platform/db/client";
import { evalCases, evalCaseVersions } from "../evals/schema";
import { sessionReplaySettings } from "../session-replay/schema";

type Db = Pick<ReturnType<typeof getDb>, "select">;

/**
 * Whether the evals of MCP servers may use the text of the traces of a project: only when a person
 * turned content reading on. A project whose setting nobody chose counts as no, which is stricter
 * than the rule of the other features (`contentOptIn`): these rows go to the code of a server.
 */
export async function traceConsent(projectId: string, db: Db): Promise<boolean> {
  const [row] = await db
    .select({ readContent: sessionReplaySettings.readContent })
    .from(sessionReplaySettings)
    .where(eq(sessionReplaySettings.projectId, projectId))
    .limit(1);
  return row?.readContent === true;
}

/** Whether one of these case versions is a copy of a turn. */
export async function hasTraceRows(
  projectId: string,
  versionIds: readonly string[],
  db: Db,
): Promise<boolean> {
  const rows = await db
    .select({ id: evalCaseVersions.id })
    .from(evalCaseVersions)
    .innerJoin(evalCases, eq(evalCases.id, evalCaseVersions.caseId))
    .where(
      and(
        eq(evalCases.projectId, projectId),
        inArray(evalCaseVersions.id, [...versionIds]),
        isNotNull(evalCaseVersions.sourceTurnId),
      ),
    )
    .limit(1);
  return rows.length > 0;
}
