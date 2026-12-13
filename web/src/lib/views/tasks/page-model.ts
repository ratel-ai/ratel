import type { TurnSourceFilter } from "@/lib/ledger/types";
import {
  type BoundReadDb,
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { getOrganizationByProjectId, type Organization } from "@/lib/platform/organizations";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import type { ReadingCoverage } from "@/lib/readings/trace-signals/coverage";
import { loadCatalogNames } from "@/lib/readings/trace-signals/signals/analysis-context";
import {
  type ComputeOutcome,
  computeSignals,
  type SignalWindow,
  signalWindow,
} from "@/lib/readings/trace-signals/signals/compute";
import { listOpenSignals } from "@/lib/readings/trace-signals/signals/queries";
import { loadWorkflowInsights } from "@/lib/readings/trace-signals/workflows/decide-queries";
import { loadWorkflowLabels } from "@/lib/readings/trace-signals/workflows/label-queries";
import { provenFixesEnabled } from "@/lib/views/fixes/gate";
import { loadFixes } from "@/lib/views/fixes/load";
import { fixSeams } from "@/lib/views/fixes/seams";
import type { FixesModel } from "@/lib/views/fixes/types";
import { loadReadingCoverage } from "@/lib/views/health/coverage-load";
import { FIXED_WINDOW_BUDGET_MS } from "@/lib/views/health/page-model";
import { readSelfCorrectionRate } from "@/lib/views/health/self-corrections/card";
import { mixOf } from "@/lib/views/health/signals/page-view";
import type { TaskFixLike } from "@/lib/views/tasks/issues";
import {
  correctionsWindowFor,
  type TaskDetailModel,
  type TaskFixSource,
  type TasksInputs,
} from "@/lib/views/tasks/model";
import {
  type ExampleRun,
  issueSources,
  type LatestTasksRun,
  loadExampleRuns,
  loadLatestTasksRun,
  loadTaskCorrections,
  loadTaskTopics,
} from "@/lib/views/tasks/queries";
import { tasksSeams } from "@/lib/views/tasks/seams";

/**
 * Everything the task pages read, each read bounded by a statement timeout
 * and degrading on its own: without the latest run there is no reading to
 * show; without names, issues, fixes, topics or self-corrections the page
 * still shows its tasks, with those parts marked as not measured. Every
 * failure is logged and reported before its fallback is used.
 *
 * Owned (ADR-0004): the tool crafter's drafted changes and its round-trip
 * price come through `tasksSeams` and `fixSeams` once it lands.
 */

const DAY_MS = 86_400_000;

export interface TasksLoadDeps {
  read: <T>(
    operation: string,
    read: (db: BoundReadDb) => Promise<T>,
    supplementary?: boolean,
  ) => Promise<T>;
  latestRun: (projectId: string, db: BoundReadDb) => Promise<LatestTasksRun | null>;
  /** The longest window the project's plan lets the Self-corrections page show. */
  planWindowDays: (projectId: string) => Promise<number>;
  /** The detectors over one window on one source's turns (FCI-83), as the signal job runs them. */
  computeSource: (
    projectId: string,
    window: SignalWindow,
    source: TurnSourceFilter,
  ) => Promise<ComputeOutcome>;
}

const defaultDeps: TasksLoadDeps = {
  read: (operation, read, supplementary = false) =>
    withStatementTimeout(read, {
      operation,
      ...(supplementary ? { timeoutMs: supplementaryReadTimeoutMs() } : {}),
    }),
  latestRun: (projectId, db) => loadLatestTasksRun(projectId, db),
  planWindowDays: async (projectId) => {
    const organization = await getOrganizationByProjectId(projectId);
    if (!organization) throw new Error("no organization for the project");
    return getAgentHealthLimits(organization).agentHealthWindowDays;
  },
  computeSource: (projectId, window, source) =>
    computeSignals(projectId, window, { source, timeBudgetMs: FIXED_WINDOW_BUDGET_MS }),
};

function fallback<T>(
  projectId: string,
  operation: string,
  value: T,
  load: () => Promise<T>,
): Promise<T> {
  return loadOrFallback({ operation, distinctId: `project:${projectId}`, fallback: value, load });
}

/** What a caller reads besides every task page's inputs. */
export interface TasksLoadOptions extends Partial<TasksLoadDeps> {
  /**
   * The project's self-corrections for the list's tile (the Tasks list and
   * `list_tasks`): two counts over up to 90 days, so only where it is shown.
   * The reading's coverage, two more counts, is read with it.
   */
  selfCorrectionsTile?: boolean;
  /**
   * One source of the project (FCI-83): the tasks, their runs and their figures are read again
   * over the latest reading's window on that source's turns alone. Absent, the stored reading.
   */
  source?: TurnSourceFilter;
}

export async function loadTasksInputs(
  projectId: string,
  { selfCorrectionsTile = false, source, ...overrides }: TasksLoadOptions = {},
): Promise<TasksInputs> {
  const deps = { ...defaultDeps, ...overrides };
  const stored = await fallback(projectId, "tasks_latest_run", null as LatestTasksRun | null, () =>
    deps.read("tasks_latest_run", (db) => deps.latestRun(projectId, db)),
  );
  const run = stored && source ? await sourceRun(projectId, stored, source, deps) : stored;
  const empty: TasksInputs = {
    projectId,
    run: null,
    stored: null,
    labels: new Map(),
    names: new Map(),
    issues: [],
    insights: null,
    fixes: [],
    recorded: null,
    projectCorrections: null,
    topics: null,
    price: null,
  };
  if (!run) return empty;
  const since = run.windowStart;
  const read = <T>(operation: string, value: T, load: (db: BoundReadDb) => Promise<T>) =>
    fallback(projectId, operation, value, () => deps.read(operation, load, true));
  const [labels, names, signalRows, insights, recorded, projectCorrections, topics, coverage] =
    await Promise.all([
      read("tasks_labels", new Map() as Awaited<ReturnType<typeof loadWorkflowLabels>>, (db) =>
        loadWorkflowLabels(projectId, db),
      ),
      read("tasks_catalog_names", new Map<string, string>(), (db) =>
        loadCatalogNames(projectId, db),
      ),
      read("tasks_open_issues", [] as Awaited<ReturnType<typeof listOpenSignals>>, (db) =>
        listOpenSignals(projectId, db),
      ),
      read("tasks_insights", null as Awaited<ReturnType<typeof loadWorkflowInsights>>, (db) =>
        loadWorkflowInsights(projectId, db),
      ),
      read(
        "tasks_self_corrections",
        null as Awaited<ReturnType<typeof loadTaskCorrections>>,
        (db) => loadTaskCorrections(projectId, since, db),
      ),
      // The tile's rate is the Self-corrections page's own, over the window it opens on.
      selfCorrectionsTile
        ? fallback(
            projectId,
            "tasks_project_self_corrections",
            null as Awaited<ReturnType<typeof readSelfCorrectionRate>>,
            async () => {
              const days = correctionsWindowFor(
                run.windowDays,
                await deps.planWindowDays(projectId),
              );
              return deps.read(
                "tasks_project_self_corrections",
                (db) => readSelfCorrectionRate(db, projectId, days),
                true,
              );
            },
          )
        : null,
      read("tasks_topics", null as Awaited<ReturnType<typeof loadTaskTopics>>, (db) =>
        loadTaskTopics(projectId, since, db),
      ),
      selfCorrectionsTile
        ? read("tasks_reading_coverage", null as ReadingCoverage | null, (db) =>
            loadReadingCoverage(
              projectId,
              {
                readAt: run.finishedAt,
                windowDays: run.windowDays,
                turnsScanned: run.turnsScanned,
                turnsInWindow: run.turnsInWindow ?? undefined,
                mix: mixOf(run.turnSourceMix),
              },
              new Date(),
              db,
              source,
            ),
          )
        : null,
    ]);
  // The tool crafter's drafted changes, once it lands (`tasksSeams`); none until then.
  const drafts = tasksSeams.loadDrafts;
  const fixes = drafts
    ? await read("tasks_pending_fixes", [] as TaskFixSource[], (db) => drafts(projectId, db, names))
    : [];
  return {
    projectId,
    run: { windowDays: run.windowDays, finishedAt: run.finishedAt, turnsScanned: run.turnsScanned },
    stored: run.workflows,
    labels,
    names,
    issues: issueSources(signalRows),
    insights: insights?.data ?? null,
    fixes,
    recorded,
    projectCorrections,
    topics,
    coverage,
    price: fixSeams.priceOf && Array.isArray(run.daily) ? fixSeams.priceOf(run.daily) : null,
  };
}

/** A task page's example runs, read when the page shows them; a failed read shows the runs without them. */
/**
 * The latest reading told for one source: its window read again on that source's turns. Throws
 * when that read fails, so a source never shows the whole project's tasks.
 */
async function sourceRun(
  projectId: string,
  stored: LatestTasksRun,
  source: TurnSourceFilter,
  deps: TasksLoadDeps,
): Promise<LatestTasksRun> {
  const end = new Date(stored.windowStart.getTime() + stored.windowDays * DAY_MS);
  const { result } = await deps.computeSource(
    projectId,
    signalWindow(end, stored.windowDays),
    source,
  );
  return {
    ...stored,
    turnsScanned: result.turnsScanned,
    turnSourceMix: result.turnSourceMix,
    turnsInWindow: null,
    workflows: result.summary.workflows ?? null,
    daily: result.summary.daily,
  };
}

export async function loadTaskExamples(
  projectId: string,
  detail: Pick<TaskDetailModel, "examples">,
  overrides: Partial<TasksLoadDeps> = {},
  names: ReadonlyMap<string, string> = new Map(),
): Promise<Map<string, ExampleRun>> {
  const deps = { ...defaultDeps, ...overrides };
  return fallback(projectId, "task_example_runs", new Map<string, ExampleRun>(), () =>
    deps.read(
      "task_example_runs",
      (db) =>
        loadExampleRuns(
          projectId,
          detail.examples.map((example) => example.turnId),
          db,
          names,
        ),
      true,
    ),
  );
}

/**
 * Fixes' open fixes (its one model, `loadFixes`), so a task counts and lists
 * the fixes its link lands on. Null when they could not be read: the task
 * pages then fall back to the drafts on the task's tools.
 */
export async function loadTaskFixes(
  projectId: string,
  organization: Organization,
  load: (input: {
    projectId: string;
    organization: Organization;
    topics: false;
  }) => Promise<Pick<FixesModel, "open">> = loadFixes,
  provenOnly: (organization: Organization) => Promise<boolean> = provenFixesEnabled,
): Promise<readonly TaskFixLike[] | null> {
  const fixes = await fallback(
    projectId,
    "tasks_fixes",
    null as readonly TaskFixLike[] | null,
    async () => (await load({ projectId, organization, topics: false })).open,
  );
  // The drafts are the fallback only where Fixes lists them; with changes stated from the traces alone, a failed read shows none.
  return fixes === null && (await provenOnly(organization)) ? [] : fixes;
}
