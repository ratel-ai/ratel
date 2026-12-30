import type { ClickHouseClient } from "@clickhouse/client";
import { and, count, desc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { listPrompts } from "@/lib/catalog/agent-config/queries";
import { skills } from "@/lib/catalog/schema";
import { runtimeCatalogEntries } from "@/lib/ingest/runtime-catalog/schema";
import { traceTurns } from "@/lib/ledger/schema";
import { ch, or as chOr, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { getOrganizationByProjectId } from "@/lib/platform/organizations";
import { loadFixes } from "@/lib/views/fixes/load";
import type { FixesModel } from "@/lib/views/fixes/types";
import { sandboxRuns } from "@/lib/views/sandboxes/schema";
import { traceScorers } from "@/lib/views/scorers/schema";
import { ownTurns } from "./cases";
import {
  type AgentFacts,
  type AgentMap,
  agentMap,
  type OpenRun,
  type RunResult,
} from "./map-model";
import { agentAnswersOf, type HarnessDb, listOpenRunsOf, livePlaybookOf } from "./queries";
import type { PromptRefusal } from "./run-part";
import { type HarnessRunRow, harnessArmResults, harnessCandidates, harnessRuns } from "./schema";
import { shipStatesOf } from "./ship";

/** The reads behind the agent map. The callers check the project and the switch first. */

const DAY_MS = 86_400_000;
/** How far back a fact looks. An older trace says little about the agent of today. */
const WINDOW_DAYS = 30;
/** The newest traces that give the model, its cost and its time. */
const NEWEST_TRACES = 200;
/** The newest ended runs that can hold a suggestion. An older one is history. */
const NEWEST_RUNS = 20;

type TraceRow = { models: string[]; cost: number | string; duration_ms: number | string };
export type Telemetry = {
  traces: TraceRow[];
  scored: { passed: number; runs: number } | null;
};

export type MapDeps = {
  db: HarnessDb;
  now: () => Date;
  telemetry: (projectId: string, since: Date) => Promise<Telemetry>;
  /** The open fixes. `mayRead`: whether the caller may read names that come from captured text. */
  fixes: (projectId: string, mayRead: boolean) => Promise<FixesModel | null>;
};

export function liveMapDeps(db: HarnessDb = getDb()): MapDeps {
  return {
    db,
    now: () => new Date(),
    telemetry: async (projectId, since) =>
      readTelemetry(projectId, since, { db, client: await telemetryReadClient() }),
    fixes: async (projectId, mayRead) => {
      const organization = await getOrganizationByProjectId(projectId);
      if (!organization) return null;
      // The same fixes as the Fixes page lists.
      return loadFixes({
        projectId,
        organization,
        topics: false,
        abilities: { mayRead },
        hallucinations: true,
      });
    },
  };
}

const logger = getLogger("harness/map");

export async function loadAgentMap(
  projectId: string,
  { mayRead }: { mayRead: boolean },
  deps: MapDeps = liveMapDeps(),
): Promise<AgentMap> {
  const { db } = deps;
  const [facts, results, openRun, fixes] = await Promise.all([
    loadFacts(projectId, deps),
    loadResults(projectId, db),
    loadOpenRun(projectId, db),
    deps.fixes(projectId, mayRead).catch((err) => {
      logger.error({ err, project_id: projectId }, "harness_map_fixes_failed");
      return null;
    }),
  ]);
  return agentMap({
    projectId,
    facts,
    results,
    openRun,
    fixes: fixes?.open ?? null,
    fixesFailed: fixes?.failed.length,
  });
}

async function loadFacts(projectId: string, deps: MapDeps): Promise<AgentFacts> {
  const { db } = deps;
  const now = deps.now();
  const since = new Date(now.getTime() - WINDOW_DAYS * DAY_MS);
  const week = new Date(now.getTime() - 7 * DAY_MS);
  const [turns, prompt, playbook, catalog, telemetry] = await Promise.all([
    db
      .select({
        all: count(),
        week: sql<number>`count(*) filter (where ${gte(traceTurns.endedAt, week)})::int`,
        calls: sql<number | null>`avg(${traceTurns.invokeCount})::float8`,
      })
      .from(traceTurns)
      .where(and(ownTurns(projectId), gte(traceTurns.endedAt, since))),
    promptFacts(projectId, db),
    playbookFacts(projectId, db),
    catalogFacts(projectId, db),
    deps.telemetry(projectId, since).catch((err) => {
      logger.error({ err, project_id: projectId }, "harness_map_telemetry_failed");
      return null;
    }),
  ]);
  const [ledger] = turns;
  return {
    hasTraces: (ledger?.all ?? 0) > 0 || (telemetry?.traces.length ?? 0) > 0,
    tasksLastWeek: ledger?.week ?? 0,
    callsPerTask: ledger?.calls ?? null,
    ...prompt,
    playbook,
    ...catalog,
    llm: telemetry ? llmOf(telemetry.traces) : "unread",
    scored: telemetry ? telemetry.scored : "unread",
  };
}

/** The prompt of the newest run when it is still live, else the first live one. */
async function promptFacts(
  projectId: string,
  db: HarnessDb,
): Promise<Pick<AgentFacts, "prompt" | "promptInTraces">> {
  const [live, runs] = await Promise.all([
    listPrompts(projectId, { status: "published" }, db),
    db
      .select()
      .from(harnessRuns)
      .where(eq(harnessRuns.projectId, projectId))
      .orderBy(desc(harnessRuns.createdAt), desc(harnessRuns.id))
      .limit(NEWEST_RUNS),
  ]);
  const improved = runs.flatMap(({ promptId }) => live.find(({ id }) => id === promptId) ?? []);
  const prompt = improved[0] ?? live[0];
  if (prompt) {
    const { name, version } = prompt;
    return { prompt: { name, version, others: live.length - 1 }, promptInTraces: null };
  }
  // A run looks at the prompts of the traces before it trains.
  const looked = runs.find(
    ({ promptId, evaluator, outcomeCode }) =>
      promptId === null && (evaluator !== null || (outcomeCode ?? "") in REFUSED_PROMPTS),
  );
  return { prompt: null, promptInTraces: looked ? inTraces(looked) : null };
}

const REFUSED_PROMPTS: Record<string, AgentFacts["promptInTraces"]> = {
  no_recorded_prompt: "missing",
  no_shared_prompt: "differs",
} satisfies Record<PromptRefusal, AgentFacts["promptInTraces"]>;

function inTraces({
  baseText,
  promptRecorded,
  outcomeCode,
}: HarnessRunRow): AgentFacts["promptInTraces"] {
  const refused = REFUSED_PROMPTS[outcomeCode ?? ""];
  if (refused) return refused;
  if (baseText) return "shared";
  return promptRecorded === false ? "missing" : "differs";
}

async function playbookFacts(projectId: string, db: HarnessDb): Promise<AgentFacts["playbook"]> {
  const live = await livePlaybookOf(projectId, db);
  return live && { version: live.version, lessons: live.playbook.items.length };
}

/** The skills are the published ones of the Catalog and the ones that the agent sent, by name. */
async function catalogFacts(
  projectId: string,
  db: HarnessDb,
): Promise<Pick<AgentFacts, "skills" | "tools">> {
  const [published, sent] = await Promise.all([
    db
      .select({ name: skills.name })
      .from(skills)
      .where(and(eq(skills.projectId, projectId), eq(skills.status, "published"))),
    db
      .select({ kind: runtimeCatalogEntries.kind, name: runtimeCatalogEntries.name })
      .from(runtimeCatalogEntries)
      .where(eq(runtimeCatalogEntries.projectId, projectId)),
  ]);
  const sentSkills = sent.filter(({ kind }) => kind === "skill");
  return {
    skills: new Set([...published, ...sentSkills].map(({ name }) => name)).size,
    tools: sent.filter(({ kind }) => kind === "tool").length,
  };
}

function llmOf(traces: readonly TraceRow[]): AgentFacts["llm"] {
  const answers = traces.filter(({ models }) => models.length > 0);
  if (answers.length === 0) return null;
  const uses = new Map<string, number>();
  for (const model of answers.flatMap(({ models }) => models)) {
    uses.set(model, (uses.get(model) ?? 0) + 1);
  }
  const mean = (values: number[]) =>
    values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  return {
    models: [...uses].sort((a, b) => b[1] - a[1]).map(([model]) => model),
    // A cost of 0 has no price.
    costUsd: mean(answers.map(({ cost }) => Number(cost)).filter((cost) => cost > 0)),
    latencyMs: mean(answers.map(({ duration_ms }) => Number(duration_ms)).filter((ms) => ms > 0)),
  };
}

/** The newest ended runs that learned something, the newest first. */
async function loadResults(projectId: string, db: HarnessDb): Promise<RunResult[]> {
  const runs = await db
    .select()
    .from(harnessRuns)
    .where(and(eq(harnessRuns.projectId, projectId), eq(harnessRuns.status, "completed")))
    .orderBy(desc(harnessRuns.createdAt), desc(harnessRuns.id))
    .limit(NEWEST_RUNS);
  const ids = runs.map(({ id }) => id);
  if (ids.length === 0) return [];
  const [candidates, arms] = await Promise.all([
    db.select().from(harnessCandidates).where(inArray(harnessCandidates.runId, ids)),
    db.select().from(harnessArmResults).where(inArray(harnessArmResults.runId, ids)),
  ]);
  const results = await Promise.all(
    runs.map(async (run): Promise<RunResult[]> => {
      const learned = candidates.filter(({ runId }) => runId === run.id);
      if (learned.length === 0) return [];
      const ships = await shipStatesOf(run, learned, db);
      return learned.flatMap((candidate) => {
        const ship = ships.get(candidate.id);
        return ship
          ? [{ run, candidate, ship, arms: arms.filter(({ runId }) => runId === run.id) }]
          : [];
      });
    }),
  );
  return results.flat();
}

async function loadOpenRun(projectId: string, db: HarnessDb): Promise<OpenRun | null> {
  const [run] = await listOpenRunsOf(projectId, db);
  return run ? { ...run, agentAnswers: await agentAnswersOf(run.id, db) } : null;
}

/** The newest traces, and the scores of the window. The runs of a sandbox are Ratel's own tests. */
export async function readTelemetry(
  projectId: string,
  since: Date,
  { db, client }: { db: HarnessDb; client: ClickHouseClient },
): Promise<Telemetry> {
  const [scorers, tests] = await Promise.all([
    db
      .select({ id: traceScorers.id, updatedAt: traceScorers.updatedAt })
      .from(traceScorers)
      .where(and(eq(traceScorers.projectId, projectId), eq(traceScorers.enabled, true))),
    db
      .select({ traceId: sandboxRuns.traceId })
      .from(sandboxRuns)
      .where(
        and(
          eq(sandboxRuns.projectId, projectId),
          isNotNull(sandboxRuns.traceId),
          gte(sandboxRuns.createdAt, new Date(since.getTime() - DAY_MS)),
        ),
      ),
  ]);
  const testIds = tests.flatMap(({ traceId }) => traceId ?? []);
  const own = testIds.length > 0 ? ch`AND trace_id NOT IN ${testIds}` : ch``;
  // A scorer that changed asks another question, so only its results since then count.
  const sameScorer = chOr(
    ...scorers.map(
      ({ id, updatedAt }) => ch`(scorer_id = ${id} AND trace_started_at >= ${updatedAt})`,
    ),
  );
  const [traces, scores] = await Promise.all([
    chRows<TraceRow>(
      client,
      ch`SELECT models, toFloat64(cost_usd) AS cost, duration_ms FROM traces FINAL
        WHERE project_id = ${projectId} AND started_at >= ${since} ${own}
        ORDER BY started_at DESC LIMIT ${NEWEST_TRACES}`,
    ),
    sameScorer
      ? chRows<{ runs: number | string; passed_runs: number | string }>(
          client,
          ch`SELECT toInt64(count()) AS runs, toInt64(countIf(ok)) AS passed_runs FROM (
              SELECT trace_id, min(passed) AS ok FROM scores FINAL
              WHERE project_id = ${projectId} AND passed IS NOT NULL
                AND trace_started_at >= ${since} AND ${sameScorer} ${own}
              GROUP BY trace_id
            )`,
        )
      : [],
  ]);
  const runs = Number(scores[0]?.runs ?? 0);
  return { traces, scored: runs > 0 ? { runs, passed: Number(scores[0]?.passed_runs) } : null };
}
