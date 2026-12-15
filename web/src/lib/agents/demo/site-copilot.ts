import { createHash } from "node:crypto";
import type { ClickHouseClient } from "@clickhouse/client";
import { inArray, sql } from "drizzle-orm";
import type { CardAction, CardEvidence, CardVisual } from "@/lib/agents/cards/types";
import { agentCards, agentMemoryItems, agentMessages, agentThreads } from "@/lib/agents/schema";
import type { MessagePart } from "@/lib/agents/threads/types";
import { DEMO_AGENT_QUESTION } from "@/lib/console/onboarding/tour-steps";
import { ch, chRows, raw } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";

/**
 * The project agent's side of the Site Copilot demo: what a team sees after the agent has read
 * the project for a while, without a model call. The installer's demo has no model key, so the
 * Overview's Needs you, the floating agent's cards, the Agent page's threads and its Memory
 * would stay empty. This writes them from the seeded traces:
 *
 *   - a proposal card: an alert on `track_material_delivery`, the tool that fails (Accept runs
 *     the `change_alert` operation, no model);
 *   - a notification card: the tools that the catalog offers and the agent never calls;
 *   - a notification card: the week in numbers;
 *   - a finished chat that answers the tour's example question, "Why does
 *     track_material_delivery fail so often?";
 *   - a few project memory items.
 *
 * Every figure comes from the project's own spans: ClickHouse's `spans` when the trace reads use
 * it (with `telemetry.clickhouse.only`, `otel_spans` holds no row), else `otel_spans`. Every row has a stable id (from the
 * project id and a key), and a run deletes those ids before it inserts them, so a rerun leaves
 * one copy. `scripts/seed.mts` runs it after the traces are in.
 */

type Db = ReturnType<typeof getDb>;

/** The tool of the story: supplier tracking times out or answers 503 (`site-copilot-turns.ts`). */
export const FAILING_TOOL = "track_material_delivery";
/** The tools the catalog offers and the plan never calls. */
export const UNUSED_TOOLS = ["export_project_report", "update_daily_log"] as const;

/** Every thread the demo may write; a rerun deletes them all, also the ones it no longer writes. */
const THREAD_KEYS = ["alert", "unused-tools", "week", "chat"] as const;
const AGENT = "project";
const AGENT_AUTHOR = "project-agent";
const DAY_MS = 86_400_000;
/** The supplier tracking call gives up at 30 s (`site-copilot-turns.ts`). */
const TIMEOUT_MS = 30_000;
const MAX_TRACES = 5;

/** What the cards and the chat say, read from the project's spans. */
export interface SiteAgentFacts {
  /** Calls of the failing tool in the 30 days, and how many failed and timed out. */
  toolCalls: number;
  toolFailures: number;
  toolTimeouts: number;
  /** Up to five traces with a failed call, newest first. */
  failedTraceIds: string[];
  /** The calls of each unused tool. */
  unusedCalls: Record<(typeof UNUSED_TOOLS)[number], number>;
  /** The last seven days. */
  weekRuns: number;
  /** Runs with a failed tool call: the run may still have answered. */
  weekRunsWithToolErrors: number;
  weekCostUsd: number;
}

export interface SiteAgentSeeded {
  cards: number;
  threads: number;
  messages: number;
  memory: number;
}

type ThreadRow = typeof agentThreads.$inferInsert;
type MessageRow = typeof agentMessages.$inferInsert;
type CardRow = typeof agentCards.$inferInsert;
type MemoryRow = typeof agentMemoryItems.$inferInsert;

export interface SiteAgentRows {
  threads: ThreadRow[];
  messages: MessageRow[];
  cards: CardRow[];
  memory: MemoryRow[];
}

/**
 * Write the project agent's demo rows for the project. Deterministic per project and clock:
 * the same ids on each run, deleted first, so a rerun replaces them instead of adding.
 */
export async function seedSiteCopilotAgent(
  input: { projectId: string; organizationId: string; nowMs?: number },
  db: Db,
): Promise<SiteAgentSeeded> {
  const nowMs = input.nowMs ?? Date.now();
  const facts = await readSiteAgentFacts(input.projectId, nowMs, db);
  const rows = planSiteCopilotAgent({ ...input, nowMs }, facts);
  await db.transaction(async (tx) => {
    // Threads cascade to their messages and cards; cards to their links and member states.
    await tx.delete(agentThreads).where(
      inArray(
        agentThreads.id,
        THREAD_KEYS.map((key) => siteAgentId(input.projectId, `thread:${key}`)),
      ),
    );
    await tx.delete(agentMemoryItems).where(
      inArray(
        agentMemoryItems.id,
        rows.memory.map((row) => row.id as string),
      ),
    );
    await tx.insert(agentThreads).values(rows.threads);
    await tx.insert(agentMessages).values(rows.messages);
    if (rows.cards.length > 0) await tx.insert(agentCards).values(rows.cards);
    await tx.insert(agentMemoryItems).values(rows.memory);
  });
  return {
    cards: rows.cards.length,
    threads: rows.threads.length,
    messages: rows.messages.length,
    memory: rows.memory.length,
  };
}

/**
 * The rows for these facts. Pure. Without a failed call in the window (a small seed), the alert
 * card is left out and the chat says that the tool did not fail.
 */
export function planSiteCopilotAgent(
  input: { projectId: string; organizationId: string; nowMs: number },
  facts: SiteAgentFacts,
): SiteAgentRows {
  const { projectId, organizationId, nowMs } = input;
  const id = (key: string) => siteAgentId(projectId, key);
  const at = (hoursAgo: number) => new Date(nowMs - hoursAgo * 3_600_000);
  const rows: SiteAgentRows = { threads: [], messages: [], cards: [], memory: [] };

  const thread = (
    key: (typeof THREAD_KEYS)[number],
    title: string,
    hoursAgo: number,
    createdBy: string | null,
  ) => {
    rows.threads.push({
      id: id(`thread:${key}`),
      projectId,
      organizationId,
      agent: AGENT,
      title,
      status: "idle",
      createdBy,
      createdAt: at(hoursAgo),
      lastMessageAt: at(hoursAgo),
    });
    return id(`thread:${key}`);
  };
  const message = (
    threadId: string,
    key: string,
    author: "human" | "agent",
    parts: MessagePart[],
    hoursAgo: number,
  ) => {
    rows.messages.push({
      id: id(`message:${key}`),
      threadId,
      projectId,
      author,
      authorName: author === "human" ? "Site lead (demo)" : null,
      parts,
      handledAt: author === "human" ? at(hoursAgo) : null,
      createdAt: at(hoursAgo),
    });
  };
  const card = (
    key: string,
    threadId: string,
    fields: Pick<CardRow, "kind" | "severity" | "title" | "summary" | "why"> & {
      evidence: CardEvidence;
      visual?: CardVisual;
      action?: CardAction;
    },
    hoursAgo: number,
  ) => {
    rows.cards.push({
      id: id(`card:${key}`),
      projectId,
      organizationId,
      agent: AGENT,
      status: "open",
      dedupeKey: `demo:${key}`,
      threadId,
      createdAt: at(hoursAgo),
      updatedAt: at(hoursAgo),
      ...fields,
      visual: fields.visual ?? null,
      action: fields.action ?? null,
    });
  };

  const failureRate = percent(facts.toolFailures, facts.toolCalls);
  const traces = facts.failedTraceIds.slice(0, MAX_TRACES);

  if (facts.toolFailures > 0) {
    const alertThread = thread("alert", `Alert on ${FAILING_TOOL} failures`, 3, null);
    const summary = `${facts.toolFailures} of ${facts.toolCalls} calls of ${FAILING_TOOL} failed in 30 days (${failureRate}). Accept to get an alert when more than 15% of the runs that call it have an error in an hour.`;
    message(alertThread, "alert", "agent", [{ type: "text", text: summary }], 3);
    card(
      "alert",
      alertThread,
      {
        kind: "proposal",
        severity: "high",
        title: `Alert on ${FAILING_TOOL} errors`,
        summary,
        why: "When supplier tracking is down, every delivery question fails or waits 30 s. Today nobody hears of it before a superintendent does.",
        evidence: [
          {
            label: "Failed calls in 30 days",
            value: `${facts.toolFailures} of ${facts.toolCalls}`,
          },
          {
            label: "Timed out after 30 s",
            value: String(facts.toolTimeouts),
            ...(traces.length > 0 ? { traceIds: traces } : {}),
          },
          {
            label: "Other failures",
            value: `${facts.toolFailures - facts.toolTimeouts} × 503 from supplier tracking`,
          },
        ],
        ...(traces.length > 0 ? { visual: [{ type: "traces" as const, traceIds: traces }] } : {}),
        action: {
          operationId: "change_alert",
          params: {
            action: "create",
            alert: {
              name: `Errors in runs that call ${FAILING_TOOL}`,
              query: {
                version: 1,
                kind: "metric",
                measures: [{ measure: "error_rate", aggregation: "rate" }],
                filters: { tools: [FAILING_TOOL] },
              },
              operator: "above",
              threshold: 0.15,
              windowMinutes: 60,
            },
          },
        },
      },
      3,
    );
  }

  const unusedThread = thread("unused-tools", "Tools that are offered and never called", 20, null);
  const unusedSummary = `${UNUSED_TOOLS.join(" and ")} are in every request's tool list, and the agent called them ${
    facts.unusedCalls.export_project_report + facts.unusedCalls.update_daily_log
  } times in 30 days. Remove them, or say in their descriptions when to use them.`;
  message(unusedThread, "unused-tools", "agent", [{ type: "text", text: unusedSummary }], 20);
  card(
    "unused-tools",
    unusedThread,
    {
      kind: "notification",
      severity: "medium",
      title: "Two tools are offered and never called",
      summary: unusedSummary,
      why: "Each unused tool costs context on every model call, and can crowd out the right one.",
      evidence: UNUSED_TOOLS.map((tool) => ({
        label: `Calls of ${tool} in 30 days`,
        value: String(facts.unusedCalls[tool]),
      })),
    },
    20,
  );

  const weekThread = thread("week", "Site Copilot this week", 30, null);
  const weekSummary = `${facts.weekRuns} runs in the last 7 days. ${facts.weekRunsWithToolErrors} of them (${percent(
    facts.weekRunsWithToolErrors,
    facts.weekRuns,
  )}) had a failed tool call. Model spend: $${facts.weekCostUsd.toFixed(2)}.`;
  message(weekThread, "week", "agent", [{ type: "text", text: weekSummary }], 30);
  card(
    "week",
    weekThread,
    {
      kind: "notification",
      severity: "info",
      title: "Site Copilot this week",
      summary: weekSummary,
      why: null,
      evidence: [
        { label: "Runs", value: String(facts.weekRuns) },
        { label: "Runs with a failed tool call", value: String(facts.weekRunsWithToolErrors) },
        { label: "Model spend", value: `$${facts.weekCostUsd.toFixed(2)}` },
      ],
    },
    30,
  );

  const chat = thread("chat", DEMO_AGENT_QUESTION, 26, null);
  message(chat, "chat:ask", "human", [{ type: "text", text: DEMO_AGENT_QUESTION }], 26);
  message(
    chat,
    "chat:answer",
    "agent",
    [
      {
        type: "tool",
        toolCallId: "demo-1",
        name: "list_spans",
        args: { tool: FAILING_TOOL, status: "error", days: 30 },
        risk: "read",
        status: "ok",
        summary: `${facts.toolFailures} failed calls`,
      },
      { type: "text", text: chatAnswer(facts, failureRate) },
    ],
    25.9,
  );

  const memory = (key: string, content: string, hoursAgo: number) => {
    rows.memory.push({
      id: id(`memory:${key}`),
      projectId,
      organizationId,
      scope: "project",
      kind: "fact",
      content,
      source: "thread",
      sourceId: chat,
      confidence: 0.9,
      authorId: AGENT_AUTHOR,
      authorName: "Project agent",
      createdAt: at(hoursAgo),
      updatedAt: at(hoursAgo),
    });
  };
  memory(
    "users",
    "Site Copilot is a general contractor's field assistant. Superintendents and project managers ask it about deliveries, schedules, RFIs, change orders and safety.",
    48,
  );
  memory(
    "tracking",
    `${FAILING_TOOL} calls the supplier's tracking service. It gives up after 30 s, and the service answers 503 during maintenance.`,
    25.9,
  );
  memory(
    "alerts",
    "The team wants to hear of a tool outage from Ratel before a superintendent reports it.",
    25.9,
  );
  return rows;
}

/** The stable id of one demo row of a project. */
export function siteAgentId(projectId: string, key: string): string {
  const hex = createHash("sha256")
    .update(`site-copilot-agent:${projectId}:${key}`, "utf8")
    .digest("hex");
  const variant = ((parseInt(hex[16] as string, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The facts the rows say, from the project's spans. */
export async function readSiteAgentFacts(
  projectId: string,
  nowMs: number,
  db: Db,
): Promise<SiteAgentFacts> {
  const client = await telemetryReadClient();
  if (client) return readSiteAgentFactsCh(client, projectId, nowMs);
  const since = new Date(nowMs - 30 * DAY_MS).toISOString();
  const weekSince = new Date(nowMs - 7 * DAY_MS).toISOString();
  const toolSpan = `execute_tool ${FAILING_TOOL}`;
  const [tool] = (
    await db.execute<{ calls: number; failures: number; timeouts: number }>(sql`
      select count(*)::int as calls,
             count(*) filter (where status_code = 2)::int as failures,
             count(*) filter (where status_code = 2 and duration_ms >= ${TIMEOUT_MS})::int as timeouts
        from otel_spans
       where project_id = ${projectId} and name = ${toolSpan} and started_at >= ${since}`)
  ).rows;
  const failed = (
    await db.execute<{ trace_id: string }>(sql`
      select trace_id from otel_spans
       where project_id = ${projectId} and name = ${toolSpan} and status_code = 2
         and started_at >= ${since}
       group by trace_id
       order by max(started_at) desc
       limit ${MAX_TRACES}`)
  ).rows;
  const unused = (
    await db.execute<{ name: string; calls: number }>(sql`
      select name, count(*)::int as calls from otel_spans
       where project_id = ${projectId} and started_at >= ${since}
         and name in (${sql.join(
           UNUSED_TOOLS.map((tool) => sql`${`execute_tool ${tool}`}`),
           sql`, `,
         )})
       group by name`)
  ).rows;
  const [week] = (
    await db.execute<{ runs: number; failed: number; cost: string | null }>(sql`
      select count(*) filter (where operation_name = 'invoke_agent')::int as runs,
             count(distinct trace_id)
               filter (where status_code = 2 and operation_name = 'execute_tool')::int as failed,
             sum(cost_usd)::text as cost
        from otel_spans
       where project_id = ${projectId} and started_at >= ${weekSince}`)
  ).rows;
  const callsOf = (tool: string) =>
    unused.find((row) => row.name === `execute_tool ${tool}`)?.calls ?? 0;
  return {
    toolCalls: tool?.calls ?? 0,
    toolFailures: tool?.failures ?? 0,
    toolTimeouts: tool?.timeouts ?? 0,
    failedTraceIds: failed.map((row) => row.trace_id),
    unusedCalls: {
      export_project_report: callsOf("export_project_report"),
      update_daily_log: callsOf("update_daily_log"),
    },
    weekRuns: week?.runs ?? 0,
    weekRunsWithToolErrors: Math.min(week?.failed ?? 0, week?.runs ?? 0),
    weekCostUsd: Number(week?.cost ?? 0),
  };
}

/** `readSiteAgentFacts` on ClickHouse: the same four reads of the project's spans. */
async function readSiteAgentFactsCh(
  client: ClickHouseClient,
  projectId: string,
  nowMs: number,
): Promise<SiteAgentFacts> {
  const since = new Date(nowMs - 30 * DAY_MS);
  const weekSince = new Date(nowMs - 7 * DAY_MS);
  const toolSpan = `execute_tool ${FAILING_TOOL}`;
  const [tool] = await chRows<{ calls: string; failures: string; timeouts: string }>(
    client,
    ch`SELECT count() AS calls, countIf(status_code = 2) AS failures,
        countIf(status_code = 2 AND duration_ms >= ${TIMEOUT_MS}) AS timeouts
      FROM spans FINAL
      WHERE project_id = ${projectId} AND name = ${toolSpan} AND started_at >= ${since}`,
  );
  const failed = await chRows<{ trace_id: string }>(
    client,
    ch`SELECT trace_id FROM spans FINAL
      WHERE project_id = ${projectId} AND name = ${toolSpan} AND status_code = 2
        AND started_at >= ${since}
      GROUP BY trace_id
      ORDER BY max(started_at) DESC
      LIMIT ${raw(String(MAX_TRACES))}`,
  );
  const unused = await chRows<{ name: string; calls: string }>(
    client,
    ch`SELECT name, count() AS calls FROM spans FINAL
      WHERE project_id = ${projectId} AND started_at >= ${since}
        AND name IN ${UNUSED_TOOLS.map((name) => `execute_tool ${name}`)}
      GROUP BY name`,
  );
  const [week] = await chRows<{ runs: string; failed: string; cost: string | null }>(
    client,
    ch`SELECT countIf(operation_name = 'invoke_agent') AS runs,
        uniqExactIf(trace_id, status_code = 2 AND operation_name = 'execute_tool') AS failed,
        toString(sum(cost_usd)) AS cost
      FROM spans FINAL
      WHERE project_id = ${projectId} AND started_at >= ${weekSince}`,
  );
  const callsOf = (name: string) =>
    Number(unused.find((row) => row.name === `execute_tool ${name}`)?.calls ?? 0);
  const runs = Number(week?.runs ?? 0);
  return {
    toolCalls: Number(tool?.calls ?? 0),
    toolFailures: Number(tool?.failures ?? 0),
    toolTimeouts: Number(tool?.timeouts ?? 0),
    failedTraceIds: failed.map((row) => row.trace_id),
    unusedCalls: {
      export_project_report: callsOf("export_project_report"),
      update_daily_log: callsOf("update_daily_log"),
    },
    weekRuns: runs,
    weekRunsWithToolErrors: Math.min(Number(week?.failed ?? 0), runs),
    weekCostUsd: Number(week?.cost ?? 0),
  };
}

function chatAnswer(facts: SiteAgentFacts, failureRate: string): string {
  if (facts.toolFailures === 0) {
    return `${FAILING_TOOL} did not fail in the last 30 days: ${facts.toolCalls} calls, all answered.`;
  }
  const other = facts.toolFailures - facts.toolTimeouts;
  return [
    `${FAILING_TOOL} failed ${facts.toolFailures} times in ${facts.toolCalls} calls over 30 days (${failureRate}). No other tool of Site Copilot fails as often.`,
    "",
    `- ${facts.toolTimeouts} calls timed out after 30 s: the supplier's tracking service did not answer.`,
    `- ${other} calls got "503 Service Unavailable: supplier tracking is down for maintenance".`,
    "",
    "The agent often retries the same call unchanged, so one outage costs a superintendent two waits. Two changes help: an alert on the tool's failures (I put a card for it in Needs you), and a shorter timeout with one retry inside the tool.",
  ].join("\n");
}

function percent(part: number, whole: number): string {
  return whole > 0 ? `${Math.round((part / whole) * 100)}%` : "0%";
}
