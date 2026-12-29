import type { BoundReadDb } from "@/lib/platform/db/statement-timeout";
import { DEFAULT_PROBLEM_THRESHOLDS } from "@/lib/readings/trace-problems/thresholds";
import { newToolTally } from "@/lib/views/eval-gate/score";
import { listSetsWithLatestRun, parseResults, parseVerdict } from "@/lib/views/eval-gate/store";
import { coveredAbilities, draftedAbilityTools } from "@/lib/views/fix-drafts/store";
import {
  abilityIssueId,
  loadAbilityGroups,
  missingAbilitiesView,
} from "@/lib/views/health/missing-abilities/load";
import { stillCovered } from "@/lib/views/health/missing-abilities/model";
import { readArchivedIssueKeys } from "@/lib/views/health/session-issues/stored";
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
  provenTest,
} from "./ability-fixes";
import { measureAbility } from "./ability-measure";
import { abilityShipments } from "./ability-shipments";
import { FIX_KIND_LABELS } from "./kinds";

const DAY_MS = 86_400_000;
/** A shipped tool is measured this long; after that, an ability people still miss is an open fix again. */
export const ABILITY_MEASURE_DAYS = 60;

/**
 * The tools to build for the missing abilities of the last days, as Agent
 * health lists them: how often each was asked for and refused, the shipped ones
 * measured and the archived ones apart. Their names come from replies read in memory.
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

  const groups = new Map(recent.grouped.groups.map((group) => [idOf(group.key), group]));
  const drafted = await draftedAbilityTools(projectId, db);
  const covered = await coveredAbilities(projectId, db);
  const minSessions = DEFAULT_PROBLEM_THRESHOLDS.minIssueSessions;
  const tests = new Map(
    (await listSetsWithLatestRun(projectId, db)).flatMap(({ set, run }) => {
      if (run?.status !== "completed") return [];
      const test = provenTest(parseVerdict(run.verdict), newToolTally(parseResults(run.results)));
      return test ? [[set.fixId, test] as const] : [];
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
      continue;
    }
    const coveredAt = covered.get(abilityFixId(id));
    const group = groups.get(id);
    if (shipped.has(id) || (group && stillCovered(group, coveredAt, minSessions))) continue;
    open.push({
      ...input,
      tool: drafted.get(abilityFixId(id)) ?? null,
      test: tests.get(abilityFixId(id)) ?? null,
      ...(coveredAt ? { recheck: true } : {}),
    });
  }
  return { open, applied, archived };
}
