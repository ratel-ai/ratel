import { and, asc, count, eq, gte, max } from "drizzle-orm";
import { agentRequests } from "@/lib/agents/schema";
import type { getDb } from "@/lib/platform/db/client";
import type { AgentKind, AgentRequest, RequestIntent, RequestStatus } from "./types";

/**
 * Where agent-to-agent requests live (`agent_requests`, spec 3.3). The protocol (`protocol.ts`)
 * reads the counts of the loop guards here and writes each request it sends.
 */

export type CreateRequestInput = {
  senderAgent: AgentKind;
  senderKey: string;
  targetAgent: AgentKind;
  targetProjectId: string | null;
  targetUserId: string | null;
  organizationId: string;
  actingUserId: string | null;
  intent: RequestIntent;
  text: string;
  originThreadId: string;
  hop: number;
};

export type CompleteRequestInput = {
  status: Exclude<RequestStatus, "pending">;
  answer?: string | null;
  error?: string | null;
};

export interface RequestStore {
  create(input: CreateRequestInput, now: Date): Promise<AgentRequest>;
  setTargetThread(requestId: string, threadId: string): Promise<void>;
  /** How many requests this agent sent since `since`: the rate limit's count. */
  countSentSince(senderKey: string, since: Date): Promise<number>;
  /** The highest hop of the requests that opened this thread, or null when none did. */
  inboundHop(threadId: string): Promise<number | null>;
  /** The `ask` requests that opened this thread and wait for its answer. */
  pendingAsks(targetThreadId: string): Promise<AgentRequest[]>;
  /** Ends a pending request; false when it was not pending any more. */
  complete(requestId: string, input: CompleteRequestInput, now: Date): Promise<boolean>;
  /** The requests sent from a thread, oldest first. */
  listByOrigin(originThreadId: string): Promise<AgentRequest[]>;
}

type Db = ReturnType<typeof getDb>;

export function createDrizzleRequestStore(db: Db): RequestStore {
  return {
    async create(input, now) {
      const { text, ...fields } = input;
      const [row] = await db
        .insert(agentRequests)
        .values({ ...fields, payload: { text }, status: "pending", createdAt: now })
        .returning();
      return toRequest(row);
    },

    async setTargetThread(requestId, threadId) {
      await db
        .update(agentRequests)
        .set({ targetThreadId: threadId })
        .where(eq(agentRequests.id, requestId));
    },

    async countSentSince(senderKey, since) {
      const [row] = await db
        .select({ n: count() })
        .from(agentRequests)
        .where(and(eq(agentRequests.senderKey, senderKey), gte(agentRequests.createdAt, since)));
      return row?.n ?? 0;
    },

    async inboundHop(threadId) {
      const [row] = await db
        .select({ hop: max(agentRequests.hop) })
        .from(agentRequests)
        .where(eq(agentRequests.targetThreadId, threadId));
      return row?.hop ?? null;
    },

    async pendingAsks(targetThreadId) {
      const rows = await db
        .select()
        .from(agentRequests)
        .where(
          and(
            eq(agentRequests.targetThreadId, targetThreadId),
            eq(agentRequests.intent, "ask"),
            eq(agentRequests.status, "pending"),
          ),
        )
        .orderBy(asc(agentRequests.createdAt));
      return rows.map(toRequest);
    },

    async complete(requestId, input, now) {
      const rows = await db
        .update(agentRequests)
        .set({
          status: input.status,
          answer: input.answer ?? null,
          error: input.error ?? null,
          completedAt: now,
        })
        .where(and(eq(agentRequests.id, requestId), eq(agentRequests.status, "pending")))
        .returning({ id: agentRequests.id });
      return rows.length > 0;
    },

    async listByOrigin(originThreadId) {
      const rows = await db
        .select()
        .from(agentRequests)
        .where(eq(agentRequests.originThreadId, originThreadId))
        .orderBy(asc(agentRequests.createdAt), asc(agentRequests.id));
      return rows.map(toRequest);
    },
  };
}

function toRequest(row: typeof agentRequests.$inferSelect): AgentRequest {
  const payload = row.payload as { text?: unknown };
  return {
    id: row.id,
    senderAgent: row.senderAgent as AgentKind,
    senderKey: row.senderKey,
    targetAgent: row.targetAgent as AgentKind,
    targetProjectId: row.targetProjectId,
    targetUserId: row.targetUserId,
    organizationId: row.organizationId,
    actingUserId: row.actingUserId,
    intent: row.intent as RequestIntent,
    text: typeof payload.text === "string" ? payload.text : "",
    originThreadId: row.originThreadId,
    targetThreadId: row.targetThreadId,
    hop: row.hop,
    status: row.status as RequestStatus,
    answer: row.answer,
    error: row.error,
    createdAt: row.createdAt,
    completedAt: row.completedAt,
  };
}
