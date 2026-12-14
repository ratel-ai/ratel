import { and, desc, eq, gte, isNotNull, ne, sql } from "drizzle-orm";
import { otelSpans } from "@/lib/ingest/otlp/schema";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";
import type { getDb } from "@/lib/platform/db/client";
import { chToolCalls } from "../../clickhouse-reads";
import { codeAgents } from "../../code-agents/schema";
import { codeAgentLinks } from "../../links/schema";
import type { SimulatorSource, SimulatorStore, ToolSimulator } from "../ports";
import { payloadValue, type RecordDeps } from "../record";
import { toolRecordings, toolSimulators } from "../schema";

type Db = Pick<
  ReturnType<typeof getDb>,
  "select" | "selectDistinct" | "insert" | "update" | "delete" | "transaction"
>;

const TOOL_NAME = sql<string>`${otelSpans.attributes}->>'gen_ai.tool.name'`;
const TOOL_ARGS = sql<unknown>`${otelSpans.attributes}->'gen_ai.tool.call.arguments'`;
const TOOL_RESULT = sql<unknown>`${otelSpans.attributes}->'gen_ai.tool.call.result'`;

/** The simulators and their recordings on Postgres, for the simulate route. */
export function createDrizzleSimulatorStore(db: Db): SimulatorStore {
  return {
    async find(projectId, toolName) {
      const [row] = await db
        .select()
        .from(toolSimulators)
        .where(and(eq(toolSimulators.projectId, projectId), eq(toolSimulators.toolName, toolName)))
        .orderBy(desc(toolSimulators.updatedAt))
        .limit(1);
      return row ? toSimulator(row) : null;
    },

    async exactRecording(simulatorId, hash) {
      const [row] = await db
        .select({ args: toolRecordings.args, result: toolRecordings.result })
        .from(toolRecordings)
        .where(
          and(eq(toolRecordings.toolSimulatorId, simulatorId), eq(toolRecordings.argsHash, hash)),
        )
        .orderBy(desc(toolRecordings.seenAt))
        .limit(1);
      return row ?? null;
    },

    recentRecordings: (simulatorId, limit) =>
      db
        .select({ args: toolRecordings.args, result: toolRecordings.result })
        .from(toolRecordings)
        .where(eq(toolRecordings.toolSimulatorId, simulatorId))
        .orderBy(desc(toolRecordings.seenAt))
        .limit(limit),
  };
}

/** The Postgres side of the drain step `tool_recordings`, without the redactor and clock. */
export function recordingStore(db: Db): Omit<RecordDeps, "redactor" | "now"> {
  return {
    async projects() {
      const rows = await db
        .selectDistinct({ projectId: codeAgentLinks.projectId })
        .from(codeAgentLinks);
      return rows.map((row) => row.projectId);
    },

    async linkedAgents(projectId) {
      return db
        .select({
          codeAgentId: codeAgentLinks.codeAgentId,
          agentKey: codeAgentLinks.agentKey,
          tools: codeAgents.tools,
        })
        .from(codeAgentLinks)
        .innerJoin(codeAgents, eq(codeAgents.id, codeAgentLinks.codeAgentId))
        .where(and(eq(codeAgentLinks.projectId, projectId), ne(codeAgents.status, "missing")));
    },

    async newestSeen(codeAgentId) {
      const [row] = await db
        .select({ seenAt: sql<Date | null>`max(${toolRecordings.seenAt})` })
        .from(toolRecordings)
        .innerJoin(toolSimulators, eq(toolSimulators.id, toolRecordings.toolSimulatorId))
        .where(eq(toolSimulators.codeAgentId, codeAgentId));
      return row?.seenAt ? new Date(row.seenAt) : null;
    },

    async toolCalls(projectId, agentKey, since, limit) {
      const client = await telemetryReadClient();
      const rows = client
        ? await chToolCalls(client, projectId, agentKey, since, limit)
        : await db
            .select({
              traceId: otelSpans.traceId,
              spanId: otelSpans.spanId,
              tool: TOOL_NAME,
              args: TOOL_ARGS,
              result: TOOL_RESULT,
              seenAt: otelSpans.startedAt,
            })
            .from(otelSpans)
            .where(
              and(
                eq(otelSpans.projectId, projectId),
                eq(otelSpans.agentKey, agentKey),
                gte(otelSpans.startedAt, since),
                isNotNull(TOOL_NAME),
                sql`${otelSpans.attributes} ? 'gen_ai.tool.call.result'`,
              ),
            )
            .orderBy(otelSpans.startedAt)
            .limit(limit);
      return rows.map((row) => ({
        ...row,
        args: payloadValue(row.args) ?? {},
        result: payloadValue(row.result),
      }));
    },

    async upsertSimulators(projectId, codeAgentId, tools) {
      const ids = new Map<string, string>();
      for (const tool of tools) {
        const [row] = await db
          .insert(toolSimulators)
          .values({
            projectId,
            codeAgentId,
            toolName: tool.name,
            schema: tool.schema ?? null,
            description: tool.description,
          })
          .onConflictDoUpdate({
            target: [toolSimulators.codeAgentId, toolSimulators.toolName],
            // A schema or a description the code declares wins over none.
            set: {
              schema: sql`coalesce(excluded.schema, ${toolSimulators.schema})`,
              description: sql`coalesce(excluded.description, ${toolSimulators.description})`,
            },
          })
          .returning({ id: toolSimulators.id });
        if (row) ids.set(tool.name, row.id);
      }
      return ids;
    },

    async saveRecordings(simulatorId, recordings, keep) {
      return db.transaction(async (tx) => {
        const added =
          recordings.length === 0
            ? []
            : await tx
                .insert(toolRecordings)
                .values(
                  recordings.map((recording) => ({ ...recording, toolSimulatorId: simulatorId })),
                )
                .onConflictDoNothing()
                .returning({ id: toolRecordings.id });
        const kept = tx
          .select({ id: toolRecordings.id })
          .from(toolRecordings)
          .where(eq(toolRecordings.toolSimulatorId, simulatorId))
          .orderBy(desc(toolRecordings.seenAt), desc(toolRecordings.id))
          .limit(keep);
        await tx
          .delete(toolRecordings)
          .where(
            and(
              eq(toolRecordings.toolSimulatorId, simulatorId),
              sql`${toolRecordings.id} not in ${kept}`,
            ),
          );
        const count = sql<number>`(select count(*)::int from ${toolRecordings} where ${toolRecordings.toolSimulatorId} = ${simulatorId})`;
        await tx
          .update(toolSimulators)
          .set({
            exampleCount: count,
            // The builder's code simulator stays `code`.
            source: sql`case when ${toolSimulators.source} = 'code' then 'code' when ${count} > 0 then 'recorded' else 'generated' end`,
            updatedAt: new Date(),
          })
          .where(eq(toolSimulators.id, simulatorId));
        return added.length;
      });
    },
  };
}

function toSimulator(row: typeof toolSimulators.$inferSelect): ToolSimulator {
  return {
    id: row.id,
    projectId: row.projectId,
    codeAgentId: row.codeAgentId,
    toolName: row.toolName,
    schema: row.schema,
    description: row.description,
    notes: row.notes,
    source: row.source as SimulatorSource,
  };
}
