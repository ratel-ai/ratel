import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import type { ReadProfile } from "@/lib/readings/trace-signals/project-profile";
import { contentSeen } from "@/lib/readings/trace-signals/run-steps/content";
import { traceSignalRuns } from "@/lib/readings/trace-signals/schema";
import { parseStoredSetup, type StoredSetup } from "@/lib/readings/trace-signals/setup-facts";

/**
 * What the pages read a project by (ADR-0020): the content its traces hold, from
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
  /** The latest stored setup facts, for the content the traces hold. */
  setup: (projectId: string) => Promise<StoredSetup | null>;
}

const DEFAULT_DEPS: ProfileReadDeps = {
  setup: (projectId) => loadLatestSetup(projectId),
};

/**
 * What the console reads a project by: only what content the traces hold, from their step types,
 * and no kind (`watch` null, ADR-0020), so a project without model calls is never asked for
 * content. Nothing read yet, or unreadable: null, and the pages read as a chat. Never throws.
 */
export async function projectProfileFor(
  projectId: string,
  deps: Partial<ProfileReadDeps> = {},
): Promise<ReadProfile | null> {
  const d = { ...DEFAULT_DEPS, ...deps };
  try {
    const content = contentSeen(await d.setup(projectId));
    return content ? { content } : null;
  } catch (err) {
    logger.error({ err, project_id: projectId }, "project profile unreadable");
    return null;
  }
}
