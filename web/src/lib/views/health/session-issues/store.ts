import { and, desc, eq, inArray, isNotNull, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { type BoundReadDb, withStatementTimeout } from "@/lib/platform/db/statement-timeout";
import type { Organization } from "@/lib/platform/organizations";
import {
  problemRowLimit,
  readOwnedTools,
  readProblemEvents,
} from "@/lib/readings/session-issues/queries";
import {
  type NewTraceSessionIssueRow,
  traceSessionIssues,
} from "@/lib/readings/session-issues/schema";
import { analyzeProblems } from "@/lib/readings/trace-problems/analyze";
import { storedCause } from "@/lib/readings/trace-problems/causes";
import { measureTarget } from "@/lib/readings/trace-problems/target";
import {
  DEFAULT_PROBLEM_THRESHOLDS,
  type ProblemThresholds,
} from "@/lib/readings/trace-problems/thresholds";
import { buildTimelines } from "@/lib/readings/trace-problems/timeline";
import {
  type Problem,
  type ProblemEventRow,
  WINDOW_PROBLEM_KINDS,
} from "@/lib/readings/trace-problems/types";
import type { CauseWaste } from "@/lib/readings/trace-problems/waste";
import { sessionFixesEnabled } from "@/lib/views/fixes/gate";
import {
  type FixAfter,
  parseFixBaseline,
  type StoredWaste,
} from "@/lib/views/fixes/session-effect";
import { FOUND_ISSUE_KIND } from "../issue-judge/found-rows";
import { MODEL_READ_KIND } from "../issue-judge/read-questions";
import { sessionIssueCoverageEnabled, sessionIssueWaitsEnabled } from "./gate";
import { readRunSummaries } from "./run-summaries";
import { APPLIED_SESSION_ISSUES_READ } from "./stored";
import { WAITS } from "./waits";

/**
 * Session issues, stored: a step of the signal run that reads the run's window with the Session
 * issues page's own read and rules, and writes each issue to `trace_session_issues` by project,
 * kind and subject. A row keeps its status across runs, so a fix made from an issue can be
 * dismissed, marked applied and measured. The page still reads the events on load; this table is
 * what Fixes reads.
 *
 * Owned (ADR-0004): the step runs only with `provenFixes` and `healthSessionIssues` both on for
 * the project's organization (`sessionFixesEnabled`), off by default and off when the switch
 * cannot be read, so the store and Fixes never run ahead of the Session issues page. Upstream
 * decides it on its own `cloud-health-session-issues`, and asks a decision model about the
 * errors the rules cannot classify; no model is asked here.
 */

/** Consecutive runs that read the window without finding an issue before it resolves: the rule `trace_signals` uses. */
export const SESSION_ISSUE_MISSES_TO_RESOLVE = 2;
const UPSERT_CHUNK = 100;

/** Whether the signal run stores session issues for this organization's projects, and Fixes reads them. No organization is off. */
export async function sessionIssuesStoreEnabled(
  organization: Pick<Organization, "id"> | null | undefined,
  enabled: (organization: Pick<Organization, "id">) => Promise<boolean> = sessionFixesEnabled,
): Promise<boolean> {
  if (!organization?.id) return false;
  return enabled(organization);
}

type StoreDb = ReturnType<typeof getDb>;

export interface StoreSessionIssuesInput {
  projectId: string;
  /** The signal run this reading belongs to. */
  runId: string;
  /** The run's window. */
  window: { start: Date; end: Date };
  windowDays: number;
  now: Date;
  /** The most rows the read takes; `TRACE_PROBLEMS_ROW_LIMIT` when left out. */
  rowLimit?: number;
  thresholds?: ProblemThresholds;
  /** Store only issues whose cause the traces hold (`evidence.ts`). On unless a caller turns it off. */
  requireEvidence?: boolean;
  /** Leave tools that wait or delegate out of "got worse (slower)" (`sessionIssueWaits`), as the page does. */
  skipWaits?: boolean;
  /** Show more, each at the tier its traces hold (`sessionIssueCoverage`), as the page does. */
  coverage?: boolean;
}

export interface StoreSessionIssuesResult {
  /** Issues the window holds, each written to its row. */
  issues: number;
  /** Of those, new rows and resolved rows found again. */
  opened: number;
  /** Open rows this reading missed for the second time in a row. */
  resolved: number;
  /** The window held more rows than one read takes: nothing is counted as missed. */
  capped: boolean;
}

/** What each issue wastes, by its id, as the fix reads it. */
export type IssueWastes = ReadonlyMap<string, StoredWaste>;

/** The reading's waste, per issue: every call counted once, shares of what the listed issues waste. */
export function issueWastes(causes: readonly CauseWaste[], tokensMeasured: boolean): IssueWastes {
  return new Map(
    causes.map((cause) => [
      cause.problemId,
      {
        share: cause.share,
        calls: cause.wastedCalls,
        failedCalls: cause.failedCalls,
        ms: Math.round(cause.wastedMs),
        bytes: Math.round(cause.wastedBytes),
        tokens: cause.tokens.input + cause.tokens.output,
        tokensMeasured,
        usd: cause.costUsd,
      },
    ]),
  );
}

function toRow(
  input: StoreSessionIssuesInput,
  problem: Problem,
  wastes: IssueWastes,
): NewTraceSessionIssueRow {
  const waste = wastes.get(problem.id);
  return {
    projectId: input.projectId,
    kind: problem.kind,
    subjectKey: problem.subjectKey,
    toolIds: [...problem.toolIds],
    status: "open",
    severity: problem.severity,
    occurrences: problem.occurrences,
    calls: problem.calls,
    sessions: problem.sessions,
    toolMs: Math.round(problem.toolMs),
    argsBytes: Math.round(problem.argsBytes),
    costUsd: problem.costUsd === null ? null : String(problem.costUsd),
    // The cause and tier of the kinds added with causes, for the fix named from the cause; the other kinds as before.
    metrics: { ...problem.metrics, ...storedCause(problem) },
    // The fingerprint only: its template has the ids, numbers and quoted values replaced. Never the message as sent.
    errorKey: problem.error?.key ?? null,
    errorTemplate: problem.error?.template ?? null,
    errorClass: problem.error?.errorClass ?? null,
    errorNoDetail: problem.error?.noDetail ?? null,
    // Names and numbers of the tool's own contract, read by rules (`hints.ts`); no message text, no values.
    hint: problem.hint ? { ...problem.hint } : null,
    // Counts only: what the fix can save at most.
    waste: waste ? { ...waste } : null,
    exampleSessionIds: problem.examples.map((example) => example.sessionId),
    windowDays: input.windowDays,
    firstSeenAt: new Date(problem.firstSeenAt),
    lastSeenAt: new Date(problem.lastSeenAt),
    lastRunId: input.runId,
    missedRuns: 0,
    updatedAt: input.now,
  };
}

const excluded = (column: string) => sql.raw(`excluded."${column}"`);

/**
 * Write a reading's issues in one transaction: upsert each by project, kind
 * and subject (its figures replaced, its first sighting kept, a `resolved` row
 * reopened unless archived, `fixed`, `muted` and the archive marks left as a
 * person set them), then count a miss against every open row, not archived,
 * the reading did not find; the second miss in a row resolves it. No row is deleted. A capped reading counts no miss: it did not see the whole window.
 */
export async function writeSessionIssues(
  input: StoreSessionIssuesInput,
  problems: readonly Problem[],
  capped: boolean,
  db: Pick<StoreDb, "transaction"> = getDb(),
  wastes: IssueWastes = new Map(),
): Promise<StoreSessionIssuesResult> {
  return db.transaction(async (tx) => {
    const existing = await tx
      .select({
        kind: traceSessionIssues.kind,
        subjectKey: traceSessionIssues.subjectKey,
        status: traceSessionIssues.status,
        archived: sql<boolean>`${traceSessionIssues.archivedAt} is not null`,
      })
      .from(traceSessionIssues)
      .where(eq(traceSessionIssues.projectId, input.projectId));
    const rowOf = new Map(existing.map((row) => [`${row.kind}:${row.subjectKey}`, row]));
    const opened = problems.filter((problem) => {
      const row = rowOf.get(problem.id);
      return row === undefined || (row.status === "resolved" && !row.archived);
    }).length;

    for (let i = 0; i < problems.length; i += UPSERT_CHUNK) {
      await tx
        .insert(traceSessionIssues)
        .values(problems.slice(i, i + UPSERT_CHUNK).map((problem) => toRow(input, problem, wastes)))
        .onConflictDoUpdate({
          target: [
            traceSessionIssues.projectId,
            traceSessionIssues.kind,
            traceSessionIssues.subjectKey,
          ],
          set: {
            toolIds: excluded("tool_ids"),
            severity: excluded("severity"),
            occurrences: excluded("occurrences"),
            calls: excluded("calls"),
            sessions: excluded("sessions"),
            toolMs: excluded("tool_ms"),
            argsBytes: excluded("args_bytes"),
            costUsd: excluded("cost_usd"),
            metrics: excluded("metrics"),
            errorKey: excluded("error_key"),
            errorTemplate: excluded("error_template"),
            errorClass: excluded("error_class"),
            errorNoDetail: excluded("error_no_detail"),
            hint: excluded("hint"),
            waste: excluded("waste"),
            exampleSessionIds: excluded("example_session_ids"),
            windowDays: excluded("window_days"),
            firstSeenAt: sql`least(${traceSessionIssues.firstSeenAt}, ${excluded("first_seen_at")})`,
            lastSeenAt: excluded("last_seen_at"),
            lastRunId: excluded("last_run_id"),
            missedRuns: sql`0`,
            // An archived row is never reopened: put back returns it as it stood. Its archive marks are not written here.
            status: sql`case when ${traceSessionIssues.status} = 'resolved' and ${traceSessionIssues.archivedAt} is null then 'open' else ${traceSessionIssues.status} end`,
            resolvedAt: sql`case when ${traceSessionIssues.status} = 'resolved' and ${traceSessionIssues.archivedAt} is null then null else ${traceSessionIssues.resolvedAt} end`,
            updatedAt: excluded("updated_at"),
          },
        });
    }

    let resolved = 0;
    if (!capped) {
      const missed = sql`${traceSessionIssues.missedRuns} + 1`;
      const rows = await tx
        .update(traceSessionIssues)
        .set({
          missedRuns: missed,
          status: sql`case when ${missed} >= ${SESSION_ISSUE_MISSES_TO_RESOLVE} then 'resolved' else ${traceSessionIssues.status} end`,
          resolvedAt: sql`case when ${missed} >= ${SESSION_ISSUE_MISSES_TO_RESOLVE} then ${input.now.toISOString()}::timestamptz else ${traceSessionIssues.resolvedAt} end`,
          updatedAt: input.now,
        })
        .where(
          and(
            eq(traceSessionIssues.projectId, input.projectId),
            inArray(traceSessionIssues.status, ["open"]),
            // An archived row is neither counted nor resolved.
            isNull(traceSessionIssues.archivedAt),
            // A row a model read, or one Ratel's agent found, is no rule's to miss: the reads and
            // the agent's sweep keep them (`issue-judge/reads.ts`, `issue-judge/find.ts`).
            notInArray(traceSessionIssues.kind, [MODEL_READ_KIND, FOUND_ISSUE_KIND]),
            or(isNull(traceSessionIssues.lastRunId), ne(traceSessionIssues.lastRunId, input.runId)),
          ),
        )
        .returning({ status: traceSessionIssues.status });
      resolved = rows.filter((row) => row.status === "resolved").length;
    }
    return { issues: problems.length, opened, resolved, capped };
  });
}

/**
 * The step itself: the window's events under the read timeout, the rules over
 * them (as the page runs them, a burst measured against the time the rows
 * cover), and the write. Throws on failure; the signal run logs it and goes on.
 */
export async function storeSessionIssues(
  input: StoreSessionIssuesInput,
  db: StoreDb = getDb(),
): Promise<StoreSessionIssuesResult> {
  const from = input.window.start;
  const to = input.window.end;
  const rowLimit = input.rowLimit ?? problemRowLimit();
  const requireEvidence = input.requireEvidence !== false;
  const { rows, truncated, ownedTools, runs } = await withStatementTimeout(
    async (tx) => ({
      ...(await readProblemEvents(tx, input.projectId, { from, to }, rowLimit)),
      ownedTools: requireEvidence ? await readOwnedTools(tx, input.projectId) : undefined,
      // Runs that ended without an answer are read from the runs' summaries, as the page reads them.
      runs: requireEvidence ? await readRunSummaries(tx, input.projectId, { from, to }) : undefined,
    }),
    { operation: "session_issues_store_read", db: db as unknown as BoundReadDb },
  );
  // Newest first: the last row is the oldest that was read.
  const since = rows.at(-1)?.at ?? from.getTime();
  // Only issues whose cause the traces hold become fixes (`evidence.ts`).
  const analysis = analyzeProblems(rows, {
    windowMs: Math.max(to.getTime() - since, 0),
    requireEvidence,
    ...(ownedTools === undefined ? {} : { ownedTools }),
    ...(runs === undefined ? {} : { runs }),
    ...(input.thresholds ? { thresholds: input.thresholds } : {}),
    ...(input.skipWaits || input.coverage ? { waits: WAITS } : {}),
    ...(input.coverage ? { coverage: true } : {}),
  });
  const result = await writeSessionIssues(
    input,
    analysis.problems,
    truncated,
    db,
    issueWastes(analysis.waste.causes, analysis.waste.tokensMeasured),
  );
  await measureAppliedFixes(input, rows, since, db);
  return result;
}

/**
 * Applied fixes measured per run at most. Of the fixes Fixes lists, a run
 * measures the ones read longest ago, so each listed fix gets fresh figures in
 * turn and none keeps old ones.
 */
export const MEASURED_FIXES_READ = 25;
const DAY_MS = 86_400_000;

/**
 * Each fix a person marked applied, measured: the rules run again over the
 * events since that moment, and what they find of the issue is written to its
 * row (`fix_after`), so Fixes can say before and since. An issue is counted
 * however few sessions it is in: after a fix, one is still one. Events older
 * than the read (`since`) were not seen, so an older fix is measured from there.
 */
export async function measureAppliedFixes(
  input: StoreSessionIssuesInput,
  rows: readonly ProblemEventRow[],
  since: number,
  db: Pick<StoreDb, "select" | "update"> = getDb(),
  limits: { listed: number; measured: number } = {
    listed: APPLIED_SESSION_ISSUES_READ,
    measured: MEASURED_FIXES_READ,
  },
): Promise<number> {
  // The applied fixes Fixes lists, the newest first.
  const listed = db
    .select({
      id: traceSessionIssues.id,
      kind: traceSessionIssues.kind,
      subjectKey: traceSessionIssues.subjectKey,
      fixedAt: traceSessionIssues.fixedAt,
      fixBaseline: traceSessionIssues.fixBaseline,
      readAt: sql<string | null>`${traceSessionIssues.fixAfter}->>'readAt'`.as("read_at"),
    })
    .from(traceSessionIssues)
    .where(
      and(
        eq(traceSessionIssues.projectId, input.projectId),
        eq(traceSessionIssues.status, "fixed"),
        isNotNull(traceSessionIssues.fixedAt),
      ),
    )
    .orderBy(desc(traceSessionIssues.fixedAt))
    .limit(limits.listed)
    .as("listed");
  // Of those, the ones read longest ago (never read first).
  const fixed = await db
    .select({
      id: listed.id,
      kind: listed.kind,
      subjectKey: listed.subjectKey,
      fixedAt: listed.fixedAt,
      fixBaseline: listed.fixBaseline,
    })
    .from(listed)
    .orderBy(sql`${listed.readAt} asc nulls first`, desc(listed.fixedAt))
    .limit(limits.measured);
  if (fixed.length === 0) return 0;
  const end = input.window.end.getTime();
  const thresholds = { ...(input.thresholds ?? DEFAULT_PROBLEM_THRESHOLDS), minIssueSessions: 1 };
  // Fixes applied at the same moment share one reading.
  const readings = new Map<number, ReadonlyMap<string, Problem>>();
  const readingFrom = (start: number) => {
    let reading = readings.get(start);
    if (!reading) {
      const analysis = analyzeProblems(
        rows.filter((row) => row.at >= start),
        { windowMs: Math.max(end - start, 0), thresholds },
      );
      reading = new Map(analysis.problems.map((problem) => [problem.id, problem]));
      readings.set(start, reading);
    }
    return reading;
  };
  const timelinesFrom = new Map<number, ReturnType<typeof buildTimelines>>();
  for (const row of fixed) {
    const start = Math.min(Math.max(row.fixedAt!.getTime(), since), end);
    const target = parseFixBaseline(row.fixBaseline)?.target;
    // An issue found against a control (a detour, a harness, a change from one day on) is not found again by the
    // rules over a few days of events: it would read as gone whatever happened. Without a target kept to read, it is not read.
    if (!target && WINDOW_PROBLEM_KINDS.some((kind) => kind === row.kind)) continue;
    const found = readingFrom(start).get(`${row.kind}:${row.subjectKey}`);
    let reading: FixAfter["target"];
    if (target) {
      // The fix's own number, read the same way over the events since it was applied.
      let timelines = timelinesFrom.get(start);
      if (!timelines) {
        timelines = buildTimelines(rows.filter((event) => event.at >= start));
        timelinesFrom.set(start, timelines);
      }
      reading = measureTarget(target.spec, timelines);
    }
    const after: FixAfter = {
      times: found?.occurrences ?? 0,
      calls: found?.calls ?? 0,
      sessions: found?.sessions ?? 0,
      days: Math.round(((end - start) / DAY_MS) * 10) / 10,
      readAt: input.now.toISOString(),
      ...(reading === undefined ? {} : { target: reading }),
    };
    await db
      .update(traceSessionIssues)
      .set({ fixAfter: { ...after } })
      .where(
        and(eq(traceSessionIssues.projectId, input.projectId), eq(traceSessionIssues.id, row.id)),
      );
  }
  return fixed.length;
}

export interface StoreWhenEnabledDeps {
  enabled: (organization: Pick<Organization, "id"> | null | undefined) => Promise<boolean>;
  store: (input: StoreSessionIssuesInput) => Promise<StoreSessionIssuesResult>;
  /** Whether the reading leaves waiting and delegating tools out (`sessionIssueWaits`); not asked when left out. */
  skipWaits?: (organization: Pick<Organization, "id"> | null | undefined) => Promise<boolean>;
  /** Whether the reading shows more (`sessionIssueCoverage`); not asked when left out. */
  coverage?: (organization: Pick<Organization, "id"> | null | undefined) => Promise<boolean>;
}

/** The step behind its switch: off, nothing is read or written and null comes back. */
export async function storeSessionIssuesWhenEnabled(
  organization: Pick<Organization, "id"> | null | undefined,
  input: StoreSessionIssuesInput,
  deps: StoreWhenEnabledDeps = {
    enabled: sessionIssuesStoreEnabled,
    store: storeSessionIssues,
    skipWaits: sessionIssueWaitsEnabled,
    coverage: sessionIssueCoverageEnabled,
  },
): Promise<StoreSessionIssuesResult | null> {
  if (!(await deps.enabled(organization))) return null;
  // The stored issues are the page's: the same tools are left out of both.
  const skipWaits = (await deps.skipWaits?.(organization)) ?? false;
  const coverage = (await deps.coverage?.(organization)) ?? false;
  return deps.store({
    ...input,
    ...(skipWaits ? { skipWaits } : {}),
    ...(coverage ? { coverage } : {}),
  });
}
