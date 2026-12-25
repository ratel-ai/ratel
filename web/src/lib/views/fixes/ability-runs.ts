import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { abilityIssueId, loadAbilityGroups } from "@/lib/views/health/missing-abilities/load";
import type { PageTask } from "@/lib/views/traces/sentiment/page-model";
import { loadPageTasks, type PageDb } from "@/lib/views/traces/sentiment/page-queries";
import { ABILITY_FIX_DAYS } from "./ability-fixes";

/**
 * The runs a "Build a tool to …" fix is tested on: the turns where the agent
 * replied that it cannot do it (the asks), and turns of tasks it completed (the
 * controls), where the new tool must stay unused. Turn ids only.
 */

/** Asks a test replays at most, newest first. */
export const ABILITY_EVAL_ASKS = 10;
/** Completed tasks a test replays beside them. */
export const ABILITY_EVAL_CONTROLS = 5;

export interface AbilityEvalRuns {
  asks: string[];
  controls: string[];
}

type Task = Pick<PageTask, "taskId" | "sessionId" | "turnIds" | "endedAt" | "result">;

/** The last turn of each: the newest asks, then the newest completed tasks of other sessions, one a session. Pure. */
export function pickAbilityEvalRuns(
  tasks: readonly Task[],
  refused: ReadonlySet<string>,
): AbilityEvalRuns {
  const newest = [...tasks].sort(
    (a, b) => b.endedAt.getTime() - a.endedAt.getTime() || (a.taskId < b.taskId ? -1 : 1),
  );
  const asked = newest.filter((task) => refused.has(task.taskId));
  const sessions = new Set(asked.map((task) => task.sessionId));
  const controls: string[] = [];
  for (const task of newest) {
    if (controls.length >= ABILITY_EVAL_CONTROLS) break;
    const turn = task.turnIds.at(-1);
    if (task.result !== "completed" || sessions.has(task.sessionId) || !turn) continue;
    sessions.add(task.sessionId);
    controls.push(turn);
  }
  return {
    asks: asked.flatMap((task) => task.turnIds.at(-1) ?? []).slice(0, ABILITY_EVAL_ASKS),
    controls,
  };
}

/** The runs for the fix of the missing ability `issueId`, over the days Fixes reads it. */
export async function loadAbilityEvalRuns(
  projectId: string,
  issueId: string,
  options: { db: PageDb; now?: Date },
): Promise<AbilityEvalRuns> {
  const organization = await getOrganizationByProjectId(projectId);
  if (!organization) return { asks: [], controls: [] };
  const days = Math.min(ABILITY_FIX_DAYS, getAgentHealthLimits(organization).agentHealthWindowDays);
  const now = options.now ?? new Date();
  const { tasks } = await loadPageTasks(
    projectId,
    { from: new Date(now.getTime() - days * 86_400_000), to: now },
    options.db,
  );
  const { grouped } = await loadAbilityGroups({ projectId, tasks, db: options.db });
  const group = grouped.groups.find((item) => abilityIssueId(projectId, item.key) === issueId);
  if (!group) return { asks: [], controls: [] };
  return pickAbilityEvalRuns(tasks, new Set(group.tasks.map((task) => task.taskId)));
}
