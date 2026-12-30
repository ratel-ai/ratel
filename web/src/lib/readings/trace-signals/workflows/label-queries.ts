import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { OTLP_MODEL_CALL } from "@/lib/ingest/otlp/derive-model-calls";
import { runtimeCatalogEntries } from "@/lib/ingest/runtime-catalog/schema";
import { jobs } from "@/lib/jobs/schema";
import { AGENT_RUN_EVENT_TYPE } from "@/lib/ledger/constants";
import { traceTurnSteps, traceTurns } from "@/lib/ledger/schema";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import { getDb } from "@/lib/platform/db/client";
import {
  eventsById,
  payloadHas,
  payloadText,
  TRACE_EVENTS,
} from "@/lib/readings/trace-event-reads";
import { traceSignalRuns, traceWorkflowLabels } from "@/lib/readings/trace-signals/schema";
import type { LabelTool } from "@/lib/readings/trace-signals/workflows/label";

/**
 * Reads and writes of the `label_workflows` job. Stored run JSON is untrusted:
 * malformed items are skipped. Asks are read only for a few example turns and
 * only when the customer captured them (the user message an SDK turn scope or
 * an OTel model call carried, else an SDK search query as a stand-in).
 */

export type LabelDb = Pick<ReturnType<typeof getDb>, "select" | "insert">;
/** What the ask readers use: they only select. */
export type AskDb = Pick<ReturnType<typeof getDb>, "select">;

export interface LabelableWorkflow {
  id: string;
  typicalOrder: string[];
  coreTools: string[];
  optionalTools: string[];
  /** Example turn ids, most useful first. */
  exampleTurnIds: string[];
}

const MAX_ITEMS = 64;
const OTLP_TURN_PREFIX = "otlp:";
const DECLARED_TURN_PREFIX = "declared:";
const HOUR_MS = 3_600_000;

const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value.filter((v): v is string => typeof v === "string" && v.length > 0)
    : [];

function exampleIds(examples: unknown): string[] {
  if (!examples || typeof examples !== "object") return [];
  const groups = examples as Record<string, unknown>;
  const ids = ["recent", "slow", "failed"].flatMap((key) =>
    Array.isArray(groups[key])
      ? (groups[key] as unknown[]).flatMap((e) =>
          e && typeof e === "object" && typeof (e as { turnId?: unknown }).turnId === "string"
            ? [(e as { turnId: string }).turnId]
            : [],
        )
      : [],
  );
  return [...new Set(ids)];
}

/** The labelable part of each stored workflow item. */
export function parseLabelableWorkflows(items: unknown): LabelableWorkflow[] {
  if (!Array.isArray(items)) return [];
  return items.slice(0, MAX_ITEMS).flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    const typicalOrder = strings(record.typicalOrder);
    if (typeof record.id !== "string" || typicalOrder.length === 0) return [];
    const core = strings(record.coreTools);
    return [
      {
        id: record.id,
        typicalOrder,
        coreTools: core.length > 0 ? core : typicalOrder,
        optionalTools: strings(record.optionalTools),
        exampleTurnIds: exampleIds(record.examples),
      },
    ];
  });
}

export async function loadLatestWorkflows(
  projectId: string,
  db: LabelDb = getDb(),
): Promise<LabelableWorkflow[]> {
  const [row] = await db
    .select({ items: sql<unknown>`${traceSignalRuns.summary} -> 'workflows' -> 'items'` })
    .from(traceSignalRuns)
    .where(and(eq(traceSignalRuns.projectId, projectId), eq(traceSignalRuns.status, "completed")))
    .orderBy(desc(traceSignalRuns.createdAt))
    .limit(1);
  return parseLabelableWorkflows(row?.items ?? null);
}

export async function loadToolDocs(
  projectId: string,
  ids: readonly string[],
  db: LabelDb = getDb(),
): Promise<LabelTool[]> {
  if (ids.length === 0) return [];
  const rows = await db
    .select({
      id: runtimeCatalogEntries.entryId,
      name: runtimeCatalogEntries.name,
      description: runtimeCatalogEntries.description,
    })
    .from(runtimeCatalogEntries)
    .where(
      and(
        eq(runtimeCatalogEntries.projectId, projectId),
        inArray(runtimeCatalogEntries.entryId, [...ids]),
      ),
    );
  return rows;
}

export async function loadLabelHashes(
  projectId: string,
  db: LabelDb = getDb(),
): Promise<Map<string, string>> {
  const rows = await db
    .select({ id: traceWorkflowLabels.workflowId, hash: traceWorkflowLabels.inputHash })
    .from(traceWorkflowLabels)
    .where(eq(traceWorkflowLabels.projectId, projectId));
  return new Map(rows.map((r) => [r.id, r.hash]));
}

/** Workflow names by id, for the page. */
export async function loadWorkflowLabels(
  projectId: string,
  db: Pick<LabelDb, "select"> = getDb(),
): Promise<Map<string, { name: string; description: string; icon: string | null }>> {
  const rows = await db
    .select({
      id: traceWorkflowLabels.workflowId,
      name: traceWorkflowLabels.name,
      description: traceWorkflowLabels.description,
      icon: traceWorkflowLabels.icon,
    })
    .from(traceWorkflowLabels)
    .where(eq(traceWorkflowLabels.projectId, projectId));
  return new Map(
    rows.map((r) => [r.id, { name: r.name, description: r.description, icon: r.icon }]),
  );
}

export interface SavedLabel {
  workflowId: string;
  inputHash: string;
  name: string;
  description: string;
  /** A WORKFLOW_ICONS key. */
  icon: string;
  model: string;
}

export async function saveLabel(
  projectId: string,
  label: SavedLabel,
  db: LabelDb = getDb(),
): Promise<void> {
  const now = new Date();
  await db
    .insert(traceWorkflowLabels)
    .values({ projectId, ...label, labelSource: "llm", createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: [traceWorkflowLabels.projectId, traceWorkflowLabels.workflowId],
      set: {
        inputHash: label.inputHash,
        name: label.name,
        description: label.description,
        icon: label.icon,
        model: label.model,
        updatedAt: now,
      },
    });
}

/** Captured asks of the given turns, at most one per turn, in the order given. */
export async function loadTurnAsks(
  projectId: string,
  turnIds: readonly string[],
  db: LabelDb = getDb(),
): Promise<string[]> {
  const byTurn = await loadAsksByTurn(projectId, turnIds, db);
  return turnIds.flatMap((id) => {
    const ask = byTurn.get(id);
    return ask ? [ask] : [];
  });
}

/**
 * Where a run's ask came from, best first: the user's own message (the SDK's
 * `turn_start`), the OTel run's ask (its agent or workflow root's, else the first
 * user message a model call carried), or, as a stand-in when neither was
 * sent, the agent's first search query.
 */
export type AskSource = "user_message" | "prompt" | "search";

export interface TurnAsk {
  text: string;
  source: AskSource;
}

/** Each given turn's captured ask text, by turn id (see {@link loadAskSourcesByTurn}). */
export async function loadAsksByTurn(
  projectId: string,
  turnIds: readonly string[],
  db: LabelDb = getDb(),
): Promise<Map<string, string>> {
  const asks = await loadAskSourcesByTurn(projectId, turnIds, db);
  return new Map([...asks].map(([id, ask]) => [id, ask.text]));
}

/** Each given turn's captured ask and its source, by turn id. */
export async function loadAskSourcesByTurn(
  projectId: string,
  turnIds: readonly string[],
  db: AskDb = getDb(),
): Promise<Map<string, TurnAsk>> {
  if (turnIds.length === 0) return new Map();
  const turns = await db
    .select({
      id: traceTurns.id,
      key: traceTurns.turnKey,
      sessionId: traceTurns.sessionId,
      startedAt: traceTurns.startedAt,
      endedAt: traceTurns.endedAt,
    })
    .from(traceTurns)
    .where(and(eq(traceTurns.projectId, projectId), inArray(traceTurns.id, [...turnIds])));
  const otlp = turns.filter((t) => t.key.startsWith(OTLP_TURN_PREFIX));
  const runtime = turns.filter((t) => !t.key.startsWith(OTLP_TURN_PREFIX));
  const declared = runtime.filter((t) => t.key.startsWith(DECLARED_TURN_PREFIX));
  // One after another: the caller may hand over one connection (a bounded read's transaction).
  const byTrace = await otlpAsks(projectId, otlp);
  const messages = await userMessages(projectId, declared);
  const queries = await runtimeAsks(
    projectId,
    runtime.map((t) => t.id),
    db,
  );
  const out = new Map<string, TurnAsk>();
  for (const turn of otlp) {
    const ask = byTrace.get(turn.key.slice(OTLP_TURN_PREFIX.length));
    if (ask) out.set(turn.id, { text: ask, source: "prompt" });
  }
  for (const [id, text] of queries) out.set(id, { text, source: "search" });
  for (const turn of declared) {
    const text = messages.get(
      messageKey(turn.sessionId, turn.key.slice(DECLARED_TURN_PREFIX.length)),
    );
    if (text) out.set(turn.id, { text, source: "user_message" });
  }
  return out;
}

const messageKey = (sessionId: string, turnId: string): string => `${sessionId}\u0000${turnId}`;

/** The user messages SDK turn scopes sent (`turn_start`), by session and turn id. */
async function userMessages(
  projectId: string,
  turns: readonly { key: string; sessionId: string; startedAt: Date; endedAt: Date | null }[],
): Promise<Map<string, string>> {
  if (turns.length === 0) return new Map();
  const ids = [...new Set(turns.map((t) => t.key.slice(DECLARED_TURN_PREFIX.length)))];
  const sessions = [...new Set(turns.map((t) => t.sessionId))];
  const from = new Date(Math.min(...turns.map((t) => t.startedAt.getTime())) - HOUR_MS);
  const to = new Date(
    Math.max(...turns.map((t) => (t.endedAt ?? t.startedAt).getTime())) + HOUR_MS,
  );
  const rows = await chRows<{
    sessionId: string | null;
    turnId: string | null;
    message: string | null;
  }>(
    await telemetryReadClient(),
    ch`SELECT session_id AS sessionId, ${payloadText("turn_id")} AS turnId,
            ${payloadText("user_message")} AS message
          FROM ${TRACE_EVENTS}
          WHERE project_id = ${projectId} AND type = 'turn_start'
            AND event_time >= ${from} AND event_time <= ${to}
            AND session_id IN ${sessions} AND ${payloadText("turn_id")} IN ${ids}
          ORDER BY event_time, id`,
  );
  const out = new Map<string, string>();
  for (const row of rows) {
    const text = row.message?.trim();
    if (!row.sessionId || !row.turnId || !text) continue;
    const key = messageKey(row.sessionId, row.turnId);
    if (!out.has(key)) out.set(key, text);
  }
  return out;
}

async function otlpAsks(
  projectId: string,
  turns: readonly { key: string; startedAt: Date; endedAt: Date | null }[],
): Promise<Map<string, string>> {
  if (turns.length === 0) return new Map();
  const traceIds = turns.map((t) => t.key.slice(OTLP_TURN_PREFIX.length));
  const from = new Date(Math.min(...turns.map((t) => t.startedAt.getTime())) - HOUR_MS);
  const to = new Date(
    Math.max(...turns.map((t) => (t.endedAt ?? t.startedAt).getTime())) + HOUR_MS,
  );
  // Model calls carry the ask; so do the tool rows of imported runs, which have no model call,
  // and agent runs (RC-742), whose ask wins: a model call's own prompt is the job's instruction,
  // not what the run was asked.
  const types = [AGENT_RUN_EVENT_TYPE, OTLP_MODEL_CALL, "invoke_end", "invoke_error"];
  const rows = await chRows<{ traceId: string | null; prompt: string | null }>(
    await telemetryReadClient(),
    ch`SELECT trace_id AS traceId, ${payloadText("prompt")} AS prompt
          FROM ${TRACE_EVENTS}
          WHERE project_id = ${projectId} AND type IN ${types} AND ${payloadHas("prompt")}
            AND event_time >= ${from} AND event_time <= ${to} AND trace_id IN ${traceIds}
          ORDER BY type = ${AGENT_RUN_EVENT_TYPE} DESC, event_time, id`,
  );
  const out = new Map<string, string>();
  for (const row of rows)
    if (row.traceId && row.prompt && !out.has(row.traceId)) out.set(row.traceId, row.prompt);
  return out;
}

async function runtimeAsks(
  projectId: string,
  turnIds: readonly string[],
  db: AskDb,
): Promise<Map<string, string>> {
  if (turnIds.length === 0) return new Map();
  // The search steps from Postgres, their queries from ClickHouse (ADR-0025).
  const steps = await db
    .select({ turnId: traceTurnSteps.turnId, eventId: traceTurnSteps.traceEventId })
    .from(traceTurnSteps)
    .where(and(inArray(traceTurnSteps.turnId, [...turnIds]), eq(traceTurnSteps.kind, "search")))
    .orderBy(asc(traceTurnSteps.ordinal));
  const queries = new Map(
    (
      await eventsById<{ id: string; query: string | null }>(
        await telemetryReadClient(),
        projectId,
        steps.map((step) => step.eventId),
        ch`id, query`,
      )
    ).map((row) => [row.id, row.query]),
  );
  const out = new Map<string, string>();
  for (const step of steps) {
    const query = queries.get(step.eventId);
    if (query && !out.has(step.turnId)) out.set(step.turnId, query);
  }
  return out;
}

/** Queue one `label_workflows` job for the project; coalesced while one is queued. */
export async function enqueueLabelWorkflowsJob(
  projectId: string,
  db: Pick<LabelDb, "insert"> = getDb(),
): Promise<{ id: string } | null> {
  const rows = await db
    .insert(jobs)
    .values({ projectId, kind: "label_workflows", status: "queued", payload: {} })
    .onConflictDoNothing()
    .returning({ id: jobs.id });
  return rows[0] ?? null;
}
