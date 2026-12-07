import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { flowsOn } from "@/lib/platform/flows-flag";
import { getLogger } from "@/lib/platform/logger";
import { projectProfilesOn } from "@/lib/platform/project-profiles-flag";
import { contentSeen } from "@/lib/readings/trace-signals/flows/content";
import {
  isContentKind,
  isWatchKind,
  type ProfileOverride,
  type ProjectProfile,
  parseStoredProfile,
  type ReadProfile,
  type ResolvedProfile,
  resolveProfile,
} from "@/lib/readings/trace-signals/project-profile";
import { projectProfileOverrides, traceSignalRuns } from "@/lib/readings/trace-signals/schema";
import { parseStoredSetup, type StoredSetup } from "@/lib/readings/trace-signals/setup-facts";

/**
 * Where a project's profile is read and changed (RTL-410): the detection the
 * latest completed signal run stored (`summary.profile`), and the override a
 * project setting keeps (`project_profile_overrides`). The pages, the setup
 * card and MCP read it through {@link projectProfileFor}, one rule for all.
 */

const logger = getLogger("trace-signals/profile");

export type ProfileDb = Pick<ReturnType<typeof getDb>, "select" | "insert" | "delete">;

/** The project's override, or null without one. Junk axes read as unset. */
export async function loadProfileOverride(
  projectId: string,
  db: Pick<ProfileDb, "select"> = getDb(),
): Promise<ProfileOverride | null> {
  const [row] = await db
    .select({ watch: projectProfileOverrides.watch, content: projectProfileOverrides.content })
    .from(projectProfileOverrides)
    .where(eq(projectProfileOverrides.projectId, projectId));
  if (!row) return null;
  const watch = isWatchKind(row.watch) ? row.watch : null;
  const content = isContentKind(row.content) ? row.content : null;
  return watch || content ? { watch, content } : null;
}

/** Keeps the override; with both axes null, the project follows the detection again. */
export async function saveProfileOverride(
  projectId: string,
  override: ProfileOverride,
  db: Pick<ProfileDb, "insert" | "delete"> = getDb(),
): Promise<void> {
  if (!override.watch && !override.content) {
    await db
      .delete(projectProfileOverrides)
      .where(eq(projectProfileOverrides.projectId, projectId));
    return;
  }
  await db
    .insert(projectProfileOverrides)
    .values({ projectId, watch: override.watch, content: override.content })
    .onConflictDoUpdate({
      target: projectProfileOverrides.projectId,
      set: { watch: override.watch, content: override.content, updatedAt: sql`now()` },
    });
}

/** What the latest completed signal run detected, or null before one stored it. */
export async function loadDetectedProfile(
  projectId: string,
  db: Pick<ProfileDb, "select"> = getDb(),
): Promise<ProjectProfile | null> {
  const [row] = await db
    .select({ profile: sql<unknown>`${traceSignalRuns.summary} -> 'profile'` })
    .from(traceSignalRuns)
    .where(and(eq(traceSignalRuns.projectId, projectId), eq(traceSignalRuns.status, "completed")))
    .orderBy(desc(traceSignalRuns.createdAt))
    .limit(1);
  return parseStoredProfile(row?.profile)?.detected ?? null;
}

/** The setup facts the latest completed signal run stored, or null. */
export async function loadLatestSetup(
  projectId: string,
  db: Pick<ProfileDb, "select"> = getDb(),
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
  /** `projectProfiles` for the project; off, every project reads as a chat. */
  enabled: (projectId: string, organizationId: string | null) => Promise<boolean>;
  /** `flows` for the project: with `projectProfiles` off, the content the traces hold, no kind. */
  flowsEnabled: (projectId: string, organizationId: string | null) => Promise<boolean>;
  /** The latest stored setup facts, for the content the traces hold. */
  setup: (projectId: string) => Promise<StoredSetup | null>;
  detected: (projectId: string) => Promise<ProjectProfile | null>;
  override: (projectId: string) => Promise<ProfileOverride | null>;
}

const DEFAULT_DEPS: ProfileReadDeps = {
  enabled: (projectId, organizationId) =>
    projectProfilesOn(organizationId ? { projectId, organizationId } : { projectId }),
  flowsEnabled: (projectId, organizationId) =>
    flowsOn(organizationId ? { projectId, organizationId } : { projectId }),
  setup: (projectId) => loadLatestSetup(projectId),
  detected: (projectId) => loadDetectedProfile(projectId),
  override: (projectId) => loadProfileOverride(projectId),
};

/**
 * What the console reads a project by. Never throws: unreadable reads as null, and the pages read
 * as a chat, as before.
 *
 * - `projectProfiles` on: the detected kind and content, with the override on top (ADR-0017).
 * - Else `flows` on: only what content the traces hold, from their step types, and no kind
 *   (`watch` null, ADR-0020): a project without model calls is never asked for content.
 * - Neither: null, as before #571.
 *
 * `organizationId`, when the caller knows it, scopes the flags.
 */
export async function projectProfileFor(
  projectId: string,
  organizationId?: string | null,
  deps: Partial<ProfileReadDeps> = {},
): Promise<ReadProfile | null> {
  const d = { ...DEFAULT_DEPS, ...deps };
  const org = organizationId ?? null;
  try {
    if (await d.enabled(projectId, org)) {
      const [detected, override] = await Promise.all([
        d.detected(projectId),
        d.override(projectId),
      ]);
      return resolveProfile(detected, override);
    }
    if (!(await d.flowsEnabled(projectId, org))) return null;
    const content = contentSeen(await d.setup(projectId));
    return content ? { watch: null, content, detected: null, overridden: false } : null;
  } catch (err) {
    logger.error({ err, project_id: projectId }, "project profile unreadable");
    return null;
  }
}

/**
 * The project's kind, for the places that set it (Settings › Project kind, the project-kind MCP
 * tools): the resolved profile with `projectProfiles` on, else null. Never throws.
 */
export async function resolvedProfileFor(
  projectId: string,
  organizationId?: string | null,
  deps: Partial<ProfileReadDeps> = {},
): Promise<ResolvedProfile | null> {
  const d = { ...DEFAULT_DEPS, ...deps };
  try {
    if (!(await d.enabled(projectId, organizationId ?? null))) return null;
    const [detected, override] = await Promise.all([d.detected(projectId), d.override(projectId)]);
    return resolveProfile(detected, override);
  } catch (err) {
    logger.error({ err, project_id: projectId }, "project profile unreadable");
    return null;
  }
}
