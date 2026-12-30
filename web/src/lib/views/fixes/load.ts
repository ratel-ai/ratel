import "@/lib/views/fixes/craft-drafts";
import "@/lib/views/quality/fix-rewrites";
import { and, eq } from "drizzle-orm";
import { skills as skillsTable } from "@/lib/catalog/schema";
import { getDb } from "@/lib/platform/db/client";
import {
  type BoundReadDb,
  supplementaryReadTimeoutMs,
  withStatementTimeout,
} from "@/lib/platform/db/statement-timeout";
import { getAgentHealthLimits, getLimits } from "@/lib/platform/entitlements";
import { getLogger } from "@/lib/platform/logger";
import type { Organization } from "@/lib/platform/organizations";
import { publicBaseUrl } from "@/lib/platform/public-url";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { loadTopicPatterns } from "@/lib/readings/topics/queries";
import { TOPIC_WINDOW_DAYS } from "@/lib/readings/topics/types";
import { figureCaption, signalTitle } from "@/lib/readings/trace-signals/claims";
import { hallucinationDetectionEnabled } from "@/lib/readings/trace-signals/hallucinations/gate";
import type { TraceSignalRow, TraceSignalRunRow } from "@/lib/readings/trace-signals/schema";
import {
  loadCatalogNames,
  loadCatalogTools,
  loadSucceededTools,
} from "@/lib/readings/trace-signals/signals/analysis-context";
import { evidenceSpanDays } from "@/lib/readings/trace-signals/signals/project-metrics";
import { latestSignalRun, listOpenSignals } from "@/lib/readings/trace-signals/signals/queries";
import {
  catalogIdentities,
  unknownToolsToProbe,
} from "@/lib/readings/trace-signals/signals/unknown-tool-standing";
import type { StoredWorkflows } from "@/lib/readings/trace-signals/signals/workflow-stored";
import { parseWindowDays } from "@/lib/readings/trace-signals/view";
import { loadWorkflowLabels } from "@/lib/readings/trace-signals/workflows/label-queries";
import {
  type WorkflowLabels,
  workflowDisplayName,
} from "@/lib/readings/trace-signals/workflows/name";
import { fixRequestsEnabled } from "@/lib/views/fix-requests/gate";
import { loadHallucinationFixes } from "@/lib/views/health/hallucinations/fix-load";
import { parseHallucinationsWindow } from "@/lib/views/health/hallucinations/paths";
import { sessionIssueAgentEnabled } from "@/lib/views/health/issue-judge/gate";
import { type AgentFixRow, readAgentFixes } from "@/lib/views/health/issue-judge/store";
import { healthOneIssueListEnabled } from "@/lib/views/health/session-issues/gate";
import {
  type AppliedSessionIssue,
  listAppliedSessionIssues,
  listOpenSessionIssues,
} from "@/lib/views/health/session-issues/stored";
import { claimModel } from "@/lib/views/health/signals/claims-model";
import { parseRunSummary, toSignalRecord } from "@/lib/views/health/signals/page-view";
import { readTaskIssues, taskIssuesEnabled } from "@/lib/views/health/task-issues/read";
import { loadPromptEditFixes } from "@/lib/views/prompt-edits/fixes";
import type { AbilityFixes } from "./ability-fixes";
import { loadAbilityFixes } from "./ability-load";
import { buildFixes, type IssueInput, type TaskInput, type TopicInput } from "./build";
import type { CatalogTool } from "./code-free";
import { NO_PRICE } from "./crafter-types";
import { needsFriction, withFriction } from "./friction";
import { provenFixesEnabled, sessionFixesEnabled } from "./gate";
import { FIX_KINDS } from "./kinds";
import { type DraftFixInput, fixSeams, type RewriteRead } from "./seams";
import { compareFixes } from "./select";
import { measureFix } from "./session-effect";
import type { SessionIssueInput } from "./session-issues";
import { type IntentGapInput, type PublishedSkill, SKILL_GAP_MIN_TURNS } from "./skill-gaps";
import { loadTopicInputs } from "./topics";
import type { Fix, FixesModel, FixSource, FixUsage } from "./types";
import { loadTaskUsage, storedTaskUsage } from "./usage";

/**
 * Fixes' reads: every source on its own, under a statement timeout, each degrading to "not
 * read" (logged and reported by `loadOrFallback`), so one failing source costs its fixes and a
 * notice, never the page. Names, tasks and topics are garnish: without them a fix loses a link,
 * not its place.
 *
 * Other pages call `loadFixes` and then pick theirs with `fixesForSubject`.
 *
 * Owned (ADR-0004): the issue and intent sources and the task usage are read here; the tool
 * crafter's drafts with their windows, quality's rewrites and the override adoption arrive
 * through `fixSeams`, each in a read of its own. Unset, a seam contributes nothing and is not a
 * failed source. With `sessionIssues` on (`gate.ts`), Fixes lists only changes stated without the
 * customer's code, and, where Session issues is on too, the stored session issues are read as
 * fixes with the ones a person marked applied. Off, neither is read and the model is as before.
 */

export interface LoadFixesDeps {
  /** The database the reads run on; the pool by default. */
  db?: BoundReadDb;
  /**
   * `sessionIssues` for the project's organization, as the signal run
   * decides whether to store the session issues (`sessionFixesEnabled`). Off, the stored session
   * issues are not read.
   */
  sessionIssuesEnabled?: (organization: Organization) => Promise<boolean>;
  /** `sessionIssues` for the project's organization: only fixes stated without the customer's code. */
  provenFixesEnabled?: (organization: Organization) => Promise<boolean>;
  /** `sessionIssueModel` for the project's organization: the Project Agent's checked fixes. Off, none is read. */
  agentFixesEnabled?: (organization: Organization) => Promise<boolean>;
  /** `hallucinationDetection` for the project's organization. Off, no fix of a hallucination is read. */
  hallucinationsEnabled?: (organization: Organization) => Promise<boolean>;
  /** `fixRequests` for the project: the proposed prompt edits (RTL-2303). Off, none is read. */
  promptEditsEnabled?: (projectId: string, organization: Organization) => Promise<boolean>;
}

const defaultDeps: LoadFixesDeps = {};

/** Published skills read for what covers an intent; a catalog this big is read as covering everything. */
const SKILLS_READ = 1_000;

interface SkillGapRead {
  intents: IntentGapInput[];
  skills: PublishedSkill[];
}

/**
 * What skill gaps are read from: each live intent's stored pattern (one row of the topic
 * reading, by a JSON path) and the published skills' tools. A catalog past `SKILLS_READ` skills
 * could cover an intent we did not read, so it raises no gap at all.
 */
export async function loadSkillGapInputs(
  projectId: string,
  db: BoundReadDb,
): Promise<SkillGapRead> {
  // In turn: both run in one transaction, on one client.
  const intents = await loadTopicPatterns(projectId, db);
  if (!intents.some((intent) => intent.turns >= SKILL_GAP_MIN_TURNS))
    return { intents: [], skills: [] };
  const rows = await db
    .select({ name: skillsTable.name, tools: skillsTable.tools })
    .from(skillsTable)
    .where(and(eq(skillsTable.projectId, projectId), eq(skillsTable.status, "published")))
    .limit(SKILLS_READ);
  if (rows.length >= SKILLS_READ) return { intents: [], skills: [] };
  const skills = rows.map((row) => ({
    name: row.name,
    tools: Array.isArray(row.tools)
      ? row.tools.filter((tool): tool is string => typeof tool === "string")
      : [],
  }));
  return { intents, skills };
}

/**
 * A read given up on after `ms` (null: no limit), so a slow one never holds the page. Its signal
 * tells a read of many queries to stop, so it does not go on for nobody.
 */
export async function within<T>(
  ms: number | null,
  read: (signal?: AbortSignal) => Promise<T>,
): Promise<T> {
  if (ms === null) return read();
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`read took more than ${ms} ms`);
      stop.abort(error);
      reject(error);
    }, ms);
  });
  return Promise.race([read(stop.signal), late]).finally(() => clearTimeout(timer));
}

export async function loadFixes(input: {
  projectId: string;
  organization: Organization;
  now?: Date;
  /** False skips the topic read, for callers that only need fixes and their issues (the Overview). */
  topics?: boolean;
  /**
   * Also list a tool to build for what people ask and the agent cannot do. It reads the window's
   * tasks and replies, so only who lists or opens fixes asks for it. The names come from captured
   * text: a reader who may not read it gets none.
   */
  abilities?: { mayRead: boolean };
  /**
   * True reads the hallucinations' fixes too (`hallucinationDetection`): for what lists fixes or
   * opens one. Off by default: they resolve no stored issue, and reading them opens the
   * conversations behind them.
   */
  hallucinations?: boolean;
  deps?: Partial<LoadFixesDeps>;
}): Promise<FixesModel> {
  const { projectId, organization } = input;
  const deps = { ...defaultDeps, ...input.deps };
  const now = input.now ?? new Date();
  const distinctId = `project:${projectId}`;
  const read = <T>(
    operation: string,
    fallback: T,
    load: (db: BoundReadDb) => Promise<T>,
    timeoutMs?: number | null,
    nestedLoops?: boolean,
  ) =>
    loadOrFallback({
      operation,
      distinctId,
      fallback,
      load: () =>
        withStatementTimeout(load, {
          operation,
          ...(deps.db ? { db: deps.db } : {}),
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
          nestedLoops,
        }),
    });

  // Rewrites exist only where quality has landed and the limits include match quality.
  const rewritesOn =
    fixSeams.loadRewrites !== undefined && getLimits(organization).matchQualityRunsPerMonth > 0;
  const supplementary = supplementaryReadTimeoutMs();

  // Both fail closed: a flag that cannot be read costs the session issues' fixes, never the page.
  const sessionIssuesOn = await (deps.sessionIssuesEnabled ?? sessionFixesEnabled)(organization);
  const provenOnly = await (deps.provenFixesEnabled ?? provenFixesEnabled)(organization);
  const agentFixesOn = await (deps.agentFixesEnabled ?? sessionIssueAgentEnabled)(organization);

  // What each tool's description and schema already say: asked only when Fixes states changes from errors alone.
  const catalog = provenOnly
    ? await read(
        "fixes_catalog_tools",
        [] as CatalogTool[],
        (db) => loadCatalogTools(projectId, db),
        supplementary,
      )
    : [];
  const [names, run, labels, issueRows, topics, gaps, sessionIssues, sessionApplied] =
    await Promise.all([
      read("fixes_catalog_names", new Map<string, string>(), (db) =>
        loadCatalogNames(projectId, db),
      ),
      read<TraceSignalRunRow | null>("fixes_signal_run", null, (db) =>
        latestSignalRun(projectId, db, "completed"),
      ),
      read<WorkflowLabels>(
        "fixes_task_labels",
        new Map(),
        (db) => loadWorkflowLabels(projectId, db),
        supplementary,
      ),
      read<TraceSignalRow[] | null>("fixes_issues", null, (db) => listOpenSignals(projectId, db)),
      input.topics === false
        ? Promise.resolve([] as TopicInput[])
        : read<TopicInput[]>(
            "fixes_topics",
            [],
            (db) => loadTopicInputs(projectId, db, now),
            supplementary,
            // With old statistics the planner expects one step in the project, and nested loops over
            // its steps then take the square of the rows.
            false,
          ),
      read<SkillGapRead | null>(
        "fixes_skill_gaps",
        null,
        (db) => loadSkillGapInputs(projectId, db),
        supplementary,
      ),
      // Stored by the signal run: one read of open rows, never the detection itself.
      sessionIssuesOn
        ? read<SessionIssueInput[] | null>(
            "fixes_session_issues",
            null,
            (db) => listOpenSessionIssues(projectId, db),
            supplementary,
          )
        : Promise.resolve([] as SessionIssueInput[]),
      // The fixes a person marked applied, to say before and since. Not read, the open fixes are still listed.
      sessionIssuesOn
        ? read<AppliedSessionIssue[]>(
            "fixes_session_applied",
            [],
            (db) => listAppliedSessionIssues(projectId, db),
            supplementary,
          )
        : Promise.resolve(null),
    ]);

  const summary = run ? parseRunSummary(run.summary) : null;
  const price = fixSeams.priceOf ? fixSeams.priceOf(summary?.daily ?? []) : NO_PRICE;
  const { loadDrafts, loadDraftWindows, loadRewrites, loadOverrideAdoption } = fixSeams;
  const [drafts, rewrites, overridesAdopted] = await Promise.all([
    loadDrafts
      ? read<DraftFixInput[] | null>("fixes_drafts", null, (db) =>
          loadDrafts(projectId, db, { names, price }),
        )
      : Promise.resolve([] as DraftFixInput[]),
    rewritesOn && loadRewrites
      ? read<RewriteRead | null>("fixes_rewrites", null, (db) =>
          loadRewrites(projectId, organization, db, now),
        )
      : Promise.resolve(null),
    rewritesOn && loadOverrideAdoption
      ? read<boolean | null>("fixes_override_adoption", null, (db) =>
          loadOverrideAdoption(projectId, db, now),
        )
      : Promise.resolve(null),
  ]);

  // The Project Agent's checked fixes (`sessionIssueModel`). Not read, the rest are still listed.
  const agentFixes = agentFixesOn
    ? await read<AgentFixRow[]>(
        "fixes_agent_fixes",
        [],
        (db) => readAgentFixes(projectId, db),
        supplementary,
      )
    : null;

  // Behind `sessionIssues` and `sentimentAnalysis`, as the issues they fix.
  const { abilities: asked } = input;
  const abilities =
    asked?.mayRead && (await taskIssuesEnabled(organization))
      ? await read<AbilityFixes | null>(
          "fixes_missing_abilities",
          null,
          (db) =>
            loadAbilityFixes(
              projectId,
              getAgentHealthLimits(organization).agentHealthWindowDays,
              now,
              db,
            ),
          supplementary,
        )
      : undefined;

  // Not in a bound transaction: the errors behind them come from ClickHouse, and no connection waits for it.
  const hallucinationWindow = parseHallucinationsWindow(
    undefined,
    getAgentHealthLimits(organization).agentHealthWindowDays,
  );
  const hallucinations =
    input.hallucinations === true &&
    (await (deps.hallucinationsEnabled ?? hallucinationDetectionEnabled)(organization).catch(
      () => false,
    ))
      ? await loadOrFallback({
          operation: "fixes_hallucinations",
          distinctId,
          fallback: null,
          load: () =>
            within(supplementary, (signal) =>
              loadHallucinationFixes({
                projectId,
                windowDays: hallucinationWindow,
                now,
                db: (deps.db ?? getDb()) as ReturnType<typeof getDb>,
                signal,
              }),
            ),
        })
      : { rows: [], found: 0, capped: false };

  const failed: FixSource[] = [];
  if (loadDrafts && drafts === null) failed.push("craft");
  if (issueRows === null) failed.push("issue");
  if (rewritesOn && rewrites === null) failed.push("rewrite");
  if (gaps === null) failed.push("intent");
  if (sessionIssues === null) failed.push("session");
  if (abilities === null) failed.push("ability");
  if (hallucinations === null) failed.push("hallucination");

  const shown = getAgentHealthLimits(organization).agentHealthSignalsShown;
  const spanDays =
    run && summary
      ? evidenceSpanDays(summary.daily, run.windowEnd, run.windowDays) || run.windowDays
      : 30;

  // Stored by the signal job; a run from before the stored totals is read live once more.
  const taskUsage = !run
    ? new Map<string, FixUsage>()
    : (storedTaskUsage(summary?.workflows, run) ??
      (await read(
        "fixes_task_usage",
        new Map<string, FixUsage>(),
        (db) => loadTaskUsage(projectId, run, db),
        supplementary,
      )));
  const draftRunIds = [...new Set((drafts ?? []).flatMap((draft) => draft.runId ?? []))];
  const windowByRun =
    loadDraftWindows && draftRunIds.length > 0
      ? await read("fixes_draft_windows", new Map<string, number | null>(), (db) =>
          loadDraftWindows(projectId, draftRunIds, db),
        )
      : new Map<string, number | null>();
  // The stored task cost survives source-event retention and matches the task page.
  for (const task of summary?.workflows?.items ?? []) {
    const cost = task.reading?.version === 1 ? task.reading.cost : null;
    if (
      cost &&
      cost.pricedRuns > 0 &&
      cost.totalUsd !== null &&
      Number.isFinite(cost.totalUsd) &&
      cost.totalUsd >= 0
    ) {
      taskUsage.set(task.id, {
        ...(taskUsage.get(task.id) ?? { tokens: null, ms: null }),
        usd: cost.totalUsd,
        windowDays: run ? (run.windowEnd.getTime() - run.windowStart.getTime()) / 86_400_000 : 30,
      });
    }
  }

  // The plan's cut, as on Agent health: the worst issues first, the rest not read.
  const issues = issueInputs(
    (issueRows ?? []).slice(0, Number.isFinite(shown) ? Math.max(0, Math.floor(shown)) : undefined),
    names,
    spanDays,
    labels,
  );
  // Asked only of a project with such an issue. A failed look-up leaves today's fix, never a wrong skip.
  const toProbe = unknownToolsToProbe(issues, catalogIdentities(names));
  const succeededToolIds =
    run && toProbe.length > 0
      ? await read(
          "fixes_unknown_tool_ok_calls",
          new Set<string>(),
          (db) => loadSucceededTools(projectId, toProbe, run, db),
          supplementary,
        )
      : new Set<string>();

  const built = buildFixes({
    projectId,
    names,
    rewrites: rewritesOn ? (rewrites?.rewrites ?? []) : null,
    dismissedRewrites: rewrites?.dismissed ?? [],
    drafts: (drafts ?? []).map((draft) =>
      draft.gain && draft.runId
        ? { ...draft, gain: { ...draft.gain, windowDays: windowByRun.get(draft.runId) ?? null } }
        : draft,
    ),
    issues,
    provenOnly,
    ...(provenOnly ? { mcpSetupUrl: mcpSetupUrl(projectId) } : {}),
    catalog,
    succeededToolIds,
    tasks: taskInputs(summary?.workflows, names, labels),
    taskUsage,
    topics,
    intents: gaps?.intents ?? null,
    skills: gaps?.skills ?? [],
    intentWindowDays: TOPIC_WINDOW_DAYS,
    overridesAdopted,
    failed,
    sessionIssues,
    ...(agentFixes ? { agentFixes } : {}),
    abilities,
    hallucinations: hallucinations && { ...hallucinations, windowDays: hallucinationWindow },
    sessionApplied:
      sessionApplied?.map((applied) => ({
        issue: applied.issue,
        appliedAt: new Date(applied.fixedAt).toISOString(),
        measured: measureFix(applied.baseline, applied.after, { sampleSize: provenOnly }),
      })) ?? null,
    // The page reads the plan's window, whatever the signal run read: the links ask for no more.
    sessionIssueWindow: {
      planDays: getAgentHealthLimits(organization).agentHealthWindowDays,
      now: now.getTime(),
      // With `sessionIssues` on, Agent health lists the session issues and their page is gone.
      ...((await healthOneIssueListEnabled(organization)) ? { onAgentHealth: true } : {}),
    },
  });

  const listed: FixesModel = abilities?.archived.length
    ? { ...built, archivedAbilities: abilities.archived }
    : built;
  // Which tasks an issue slowed down: read only for who lists or opens fixes, and only when one
  // resolves a session issue. Not in a bound transaction, as the events are in ClickHouse.
  const model =
    asked && needsFriction(listed)
      ? withFriction(
          listed,
          await loadOrFallback({
            operation: "fixes_friction",
            distinctId,
            fallback: null,
            load: () =>
              within(supplementary, () =>
                readTaskIssues({
                  projectId,
                  organization,
                  windowDays: parseWindowDays(
                    undefined,
                    getAgentHealthLimits(organization).agentHealthWindowDays,
                  ),
                  mayRead: asked.mayRead,
                  now,
                }),
              ),
          }),
        )
      : listed;

  // RTL-2303: the proposed prompt edits, behind `fixRequests`. Not read, the rest are still listed.
  const promptEditsOn = await (
    deps.promptEditsEnabled ??
    ((id: string, org: Organization) =>
      fixRequestsEnabled({ projectId: id, organizationId: org.id }))
  )(projectId, organization);
  if (!promptEditsOn) return model;
  const promptFixes = await read<Fix[] | null>(
    "fixes_prompt_edits",
    null,
    (db) => loadPromptEditFixes(projectId, now, db),
    supplementary,
  );
  if (promptFixes === null) return { ...model, failed: [...model.failed, "prompt"] };
  return {
    ...model,
    open: [...model.open, ...promptFixes].sort((a, b) => compareFixes(a, b, FIX_KINDS)),
  };
}

/** Open issues in their own words, for the limits' cut (worst first). */
export function issueInputs(
  rows: readonly TraceSignalRow[],
  names: ReadonlyMap<string, string>,
  spanDays: number,
  labels: WorkflowLabels,
): IssueInput[] {
  return rows.flatMap((row): IssueInput[] => {
    // A kind this build cannot tell in words is left out until it can.
    const record = toSignalRecord(row);
    if (!record) return [];
    const claim = claimModel(record, names, spanDays, labels);
    const storedRoute = typeof record.metrics.route === "string" ? record.metrics.route : null;
    return [
      {
        id: record.id,
        kind: record.kind,
        route: storedRoute ?? claim.fixRoute,
        subjectKind: record.subjectKind,
        subjectKey: record.subjectKey,
        toolIds: record.subjectKind === "query_cluster" ? [] : [...record.subjectIds],
        taskId: record.subjectKind === "workflow" ? record.subjectKey : null,
        topicId: (record.subjectKind as string) === "topic" ? record.subjectKey : null,
        title: signalTitle(record.kind),
        claim: claim.claim,
        cost: claim.cost,
        figureRaw: claim.figure.raw,
        figure: claim.figure.display
          ? { display: claim.figure.display, caption: figureCaption(record.kind, claim.figure) }
          : null,
        fix: claim.fix,
        caveat: claim.caveat,
        severity: record.severity,
        impact: record.impact,
        n: record.n,
        totalTurns: record.totalTurns,
        metrics: record.metrics,
        proposal:
          row.proposalKind && row.proposalId
            ? { kind: row.proposalKind, id: row.proposalId }
            : null,
        firstSeenAt: record.firstSeenAt,
      },
    ];
  });
}

/** The tasks of the latest reading, named as Agent health names them. */
export function taskInputs(
  workflows: StoredWorkflows | undefined,
  names: ReadonlyMap<string, string>,
  labels: WorkflowLabels,
): TaskInput[] {
  return (workflows?.items ?? []).map((workflow) => ({
    id: workflow.id,
    label: workflowDisplayName(workflow, names, labels),
    named: labels.has(workflow.id),
    runs: workflow.runs,
    tools: workflow.coreTools,
  }));
}

/** The project's MCP setup page, absolute, for a fix's instructions; null without a public origin. */
function mcpSetupUrl(projectId: string): string | null {
  try {
    return `${publicBaseUrl()}/project/${projectId}/mcp-setup`;
  } catch (error) {
    getLogger("fixes/load").warn({ err: error }, "mcp setup link left out: no public origin");
    return null;
  }
}
