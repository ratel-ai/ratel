import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import { listSetsWithLatestRun, parseTally } from "@/lib/views/eval-gate/store";
import { coveredAbilities, draftedAbilityTools } from "@/lib/views/fix-drafts/store";
import {
  abilityIssueId,
  loadAbilityGroups,
  missingAbilitiesView,
} from "@/lib/views/health/missing-abilities/load";
import { readArchivedIssueKeys } from "@/lib/views/health/session-issues/stored";
import { issueGain } from "@/lib/views/health/task-issues/gain";
import type { TaskIssue } from "@/lib/views/health/task-issues/model";
import type { PageTask } from "@/lib/views/traces/sentiment/page-model";
import { loadPageTasks } from "@/lib/views/traces/sentiment/page-queries";
import {
  ABILITY_FIX_DAYS,
  type AbilityFixes,
  type AbilityFixInput,
  abilityFixId,
  abilityFixInputs,
  abilityFixTitle,
  abilitySubject,
  solvedAsks,
} from "./ability-fixes";
import { measureAbility } from "./ability-measure";
import { abilityShipments } from "./ability-shipments";
import { FIX_KIND_LABELS } from "./kinds";
import { UNMEASURED } from "./review";

const DAY_MS = 86_400_000;
/** A shipped tool is measured this long; after that, an ability people still miss is an open fix again. */
export const ABILITY_MEASURE_DAYS = 60;

/**
 * The tools to build for the missing abilities of the last days, as Agent
 * health lists them: what each can gain at most, the shipped ones measured and
 * the archived ones apart. Their names come from replies read in memory.
 */
export async function loadAbilityFixes(
  projectId: string,
  planDays: number,
  now: Date,
  db: BoundReadDb,
): Promise<AbilityFixes> {
  const days = Math.min(ABILITY_FIX_DAYS, planDays);
  const ago = (count: number) => new Date(now.getTime() - count * DAY_MS);
  // In turn: they run in one transaction, on one client.
  const shipments = await abilityShipments(projectId, ago(ABILITY_MEASURE_DAYS), db);
  const archivedKeys = await readArchivedIssueKeys(projectId, db);
  const idOf = (key: string) => abilityIssueId(projectId, key);
  const read = async (tasks: readonly PageTask[], minSessions?: number) => {
    const found = await loadAbilityGroups({
      projectId,
      tasks,
      db,
      ...(minSessions === undefined ? {} : { minSessions }),
    });
    const { rows } = missingAbilitiesView(projectId, found, { windowDays: days, mayRead: true });
    return { grouped: found.grouped, inputs: abilityFixInputs(rows, found.grouped, idOf) };
  };

  const { tasks } = await loadPageTasks(projectId, { from: ago(days), to: now }, db);
  const recent = await read(tasks);
  const applied: AbilityFixes["applied"][number][] = [];
  if (shipments.size > 0) {
    const first = Math.min(...[...shipments.values()].map((at) => at.getTime()));
    const wide = await loadPageTasks(
      projectId,
      { from: new Date(first - days * DAY_MS), to: now },
      db,
    );
    // Every ability counts here: one that stopped failing is what a shipped tool should show.
    const all = await read(wide.tasks, 1);
    const groups = new Map(all.grouped.groups.map((group) => [idOf(group.key), group]));
    for (const input of all.inputs) {
      const shippedAt = shipments.get(abilityFixId(input.row.id));
      const group = groups.get(input.row.id);
      if (!shippedAt || !group || archivedKeys.has(input.row.id)) continue;
      applied.push({
        input,
        appliedAt: shippedAt.toISOString(),
        measured: measureAbility({
          tasks: wide.tasks,
          refused: new Set(group.tasks.map((task) => task.taskId)),
          shippedAt,
          days,
          now,
        }),
      });
    }
  }
  const shipped = new Set(applied.map(({ input }) => input.row.id));

  const mainIssue = new Map<string, TaskIssue>(
    recent.grouped.groups.flatMap((group) =>
      group.tasks.map((task): [string, TaskIssue] => [
        task.taskId,
        { main: idOf(group.key), also: [] },
      ]),
    ),
  );
  const drafted = await draftedAbilityTools(projectId, db);
  const covered = await coveredAbilities(projectId, db);
  const tests = new Map(
    (await listSetsWithLatestRun(projectId, db)).flatMap(({ set, run }) => {
      const [before, after] = [parseTally(run?.before), parseTally(run?.after)];
      if (run?.status !== "completed" || !before || !after) return [];
      if (UNMEASURED.has(run.verdict ?? "")) return [];
      return [
        [set.fixId, { before: before.passed, after: after.passed, total: after.total }] as const,
      ];
    }),
  );
  const open: AbilityFixInput[] = [];
  const archived: AbilityFixes["archived"][number][] = [];
  for (const input of recent.inputs) {
    const { id } = input.row;
    const archivedAt = archivedKeys.get(id);
    if (archivedAt) {
      archived.push({
        id: abilityFixId(id),
        kind: "ability_fix",
        ref: { kind: "ability_fix", subjectKey: abilitySubject(id) },
        title: abilityFixTitle(input.row),
        label: FIX_KIND_LABELS.build,
        archivedAt,
      });
    } else if (!shipped.has(id) && !covered.has(abilityFixId(id))) {
      const test = tests.get(abilityFixId(id)) ?? null;
      open.push({
        ...input,
        gain: issueGain(tasks, mainIssue, new Set([id]), test && solvedAsks(test)),
        tool: drafted.get(abilityFixId(id)) ?? null,
        test,
      });
    }
  }
  return { open, applied, archived };
}
