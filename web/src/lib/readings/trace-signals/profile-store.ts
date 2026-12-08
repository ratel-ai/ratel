import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { runStepsOn } from "@/lib/platform/run-steps-flag";
import type { ReadProfile } from "@/lib/readings/trace-signals/project-profile";
import { contentSeen } from "@/lib/readings/trace-signals/run-steps/content";
import { traceSignalRuns } from "@/lib/readings/trace-signals/schema";
import { parseStoredSetup, type StoredSetup } from "@/lib/readings/trace-signals/setup-facts";

/**
 * What the pages read a project by (ADR-0020), behind `runSteps`: the content its traces hold, from
 * the step types the latest completed signal run saw, and no project kind. The pages, the setup
 * card and MCP read it through {@link projectProfileFor}, one rule for all.
 */

const logger = getLogger("trace-signals/profile");

export type ProfileDb = Pick<ReturnType<typeof getDb>, "select">;

/** The setup facts the latest completed signal run stored, or null. */
export async function loadLatestSetup(
  projectId: string,
  db: ProfileDb = getDb(),
): Promise<StoredSetup | null> {
  const [row] = await db
    .select({ setup: sql<unknown>`${traceSignalRuns.summary} -> 'setup'` })
    .from(traceSignalRuns)
    .where(and(eq(traceSignalRuns.projectId, projectId), eq(traceSignalRuns.status, "completed")))
    .orderBy(desc(traceSignalRuns.createdAt))
    .limit(1);
  return parseStoredSetup(row?.setup);
}

export interface ProfileReadDeps {
  /** `runSteps` for the project: on, the content the traces hold; off, null, as before #571. */
  runStepsEnabled: (projectId: string, organizationId: string | null) => Promise<boolean>;
  /** The latest stored setup facts, for the content the traces hold. */
  setup: (projectId: string) => Promise<StoredSetup | null>;
}

const DEFAULT_DEPS: ProfileReadDeps = {
  runStepsEnabled: (projectId, organizationId) =>
    runStepsOn(organizationId ? { projectId, organizationId } : { projectId }),
  setup: (projectId) => loadLatestSetup(projectId),
};

/**
 * What the console reads a project by. Never throws: unreadable reads as null, and the pages read
 * as a chat, as before #571.
 *
 * - `runSteps` on: only what content the traces hold, from their step types, and no kind (`watch`
 *   null, ADR-0020): a project without model calls is never asked for content.
 * - Off, or nothing read yet: null, as before #571.
 *
 * `organizationId`, when the caller knows it, scopes the flag.
 */
export async function projectProfileFor(
  projectId: string,
  organizationId?: string | null,
  deps: Partial<ProfileReadDeps> = {},
): Promise<ReadProfile | null> {
  const d = { ...DEFAULT_DEPS, ...deps };
  try {
    if (!(await d.runStepsEnabled(projectId, organizationId ?? null))) return null;
    const content = contentSeen(await d.setup(projectId));
    return content ? { content } : null;
  } catch (err) {
    logger.error({ err, project_id: projectId }, "project profile unreadable");
    return null;
  }
}
