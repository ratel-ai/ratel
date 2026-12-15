import { featureEnabled } from "@/lib/platform/experimental-features";
import { getProjectById } from "@/lib/platform/projects/queries";
import { LOW_CONFIDENCE_FLOOR } from "@/lib/readings/trace-signals/view";

/**
 * The first look: a new project's first reading, made as soon as it has the turns of the
 * low-confidence floor instead of the usual first-reading floor. Agent health shows such a
 * reading marked as low confidence, and the usual first reading follows at its own floor. It is
 * part of the onboarding flow (`onboardingFlow`): a person who just connected an agent sees
 * something of their own runs the same day, not after fifty turns.
 */

/** A run as the rule reads it: how many turns it scanned. */
export type FirstLookRun = { turnsScanned: number };

/**
 * Whether the first look is due: the project has the look's turns, and no reading has read that
 * many yet. One look only: the reading it makes scans at least the floor, so the next one waits
 * for the usual floor. `lookFloor` null: the project gets no first look.
 */
export function firstLookDue(
  latest: FirstLookRun | null,
  closedTurns: number,
  lookFloor: number | null,
): boolean {
  if (lookFloor === null || closedTurns < lookFloor) return false;
  return latest === null || latest.turnsScanned < lookFloor;
}

/** The first look's floor for a project: the low-confidence floor with the flow on, else none. */
export async function firstLookFloorFor(projectId: string): Promise<number | null> {
  try {
    const project = await getProjectById(projectId);
    if (!project) return null;
    const on = await featureEnabled("onboardingFlow", {
      organizationId: project.organizationId,
      projectId,
    });
    return on ? LOW_CONFIDENCE_FLOOR : null;
  } catch {
    // The look is an extra: a project or a switch that cannot be read leaves the usual floor.
    return null;
  }
}

/**
 * What a completed reading adds to its `trace_signal_run_completed` event when it is the
 * project's first: that it is, and how long after the project was made it landed. Time to the
 * first reading is the onboarding's measure of how soon a person sees something of their own
 * runs. Nothing for a later reading.
 */
export function firstReadingFields(input: {
  /** The newest run before this one; null when there was none. */
  previous: { status: string } | null;
  /** When the project was made; null when it cannot be read. */
  projectCreatedAt: Date | null;
  finishedAt: Date;
}): { first_reading: true; project_age_s: number | null } | { first_reading: false } {
  if (input.previous?.status === "completed") return { first_reading: false };
  const age = input.projectCreatedAt
    ? Math.max(
        0,
        Math.round((input.finishedAt.getTime() - input.projectCreatedAt.getTime()) / 1000),
      )
    : null;
  return { first_reading: true, project_age_s: age };
}

/** When a project was made; null when it is gone or the read fails (the event still goes). */
export async function projectCreatedAt(projectId: string): Promise<Date | null> {
  try {
    return (await getProjectById(projectId))?.createdAt ?? null;
  } catch {
    return null;
  }
}
