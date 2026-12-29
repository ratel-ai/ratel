import { and, count, eq, inArray, ne, notLike } from "drizzle-orm";
import { SETUP_COMPLETE } from "@/lib/console/onboarding/plan/marks";
import { getDb } from "@/lib/platform/db/client";
import { evalExperiments } from "@/lib/views/evals/schema";
import { codeAgents } from "@/lib/views/repositories/code-agents/schema";
import { SERVER_NAMES } from "@/lib/views/sandboxes/domain/server-image";
import { sandboxes, sandboxVersions } from "@/lib/views/sandboxes/schema";
import { traceScorers } from "@/lib/views/scorers/schema";
import { onboardingSkippedSteps } from "./schema";

type Db = Pick<ReturnType<typeof getDb>, "select" | "selectDistinct" | "insert" | "delete">;

/** The steps the project skipped, and the marks of its setup (`plan/marks.ts`). */
export async function listSkippedSteps(projectId: string, db: Db = getDb()): Promise<string[]> {
  const rows = await db
    .select({ step: onboardingSkippedSteps.step })
    .from(onboardingSkippedSteps)
    .where(eq(onboardingSkippedSteps.projectId, projectId));
  return rows.map((row) => row.step);
}

/**
 * Marks steps skipped, or (skipped false) takes the marks away. A step that comes back opens a
 * setup that was complete again. Both are idempotent.
 */
export async function setStepsSkipped(
  projectId: string,
  steps: readonly string[],
  skipped: boolean,
  db: Db = getDb(),
): Promise<void> {
  if (steps.length === 0) return;
  if (skipped) {
    await db
      .insert(onboardingSkippedSteps)
      .values(steps.map((step) => ({ projectId, step })))
      .onConflictDoNothing();
    return;
  }
  await db
    .delete(onboardingSkippedSteps)
    .where(
      and(
        eq(onboardingSkippedSteps.projectId, projectId),
        inArray(onboardingSkippedSteps.step, [...steps, SETUP_COMPLETE]),
      ),
    );
}

/**
 * Scorers someone made. A preset scorer is added by Ratel when a task gets its defaults, so it
 * does not say that the project set one up.
 */
export async function countOwnScorers(projectId: string, db: Db = getDb()): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(traceScorers)
    .where(and(eq(traceScorers.projectId, projectId), ne(traceScorers.kind, "preset")));
  return row?.n ?? 0;
}

export async function countCodeAgents(projectId: string, db: Db = getDb()): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(codeAgents)
    .where(eq(codeAgents.projectId, projectId));
  return row?.n ?? 0;
}

/** The distinct statuses of the project's sandbox versions. */
export async function sandboxVersionStatuses(
  projectId: string,
  db: Db = getDb(),
): Promise<string[]> {
  const rows = await db
    .selectDistinct({ status: sandboxVersions.status })
    .from(sandboxVersions)
    .innerJoin(sandboxes, eq(sandboxes.id, sandboxVersions.sandboxId))
    // The image of an MCP server is not a sandbox of an agent.
    .where(and(eq(sandboxVersions.projectId, projectId), notLike(sandboxes.name, SERVER_NAMES)));
  return rows.map((row) => row.status);
}

/** The distinct states of the project's eval runs. */
export async function experimentStates(projectId: string, db: Db = getDb()): Promise<string[]> {
  const rows = await db
    .selectDistinct({ state: evalExperiments.state })
    .from(evalExperiments)
    .where(eq(evalExperiments.projectId, projectId));
  return rows.map((row) => row.state);
}
