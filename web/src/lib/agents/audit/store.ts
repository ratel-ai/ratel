import { desc, eq } from "drizzle-orm";
import type { CardSurface } from "@/lib/agents/cards/domain";
import { agentAuditEntries } from "@/lib/agents/schema";
import type { getDb } from "@/lib/platform/db/client";

/**
 * The agents' audit log (spec section 11): one entry for each state change an agent made, with the
 * acting agent, the person who approved it, the surface, the consent and the state before and
 * after. An entry is written after the operation ran, success or failure. A member's own change of
 * an agent's routine (D24) is an entry too: its consent is `member`, its approver the member.
 */

/**
 * Where the consent came from: a surface, `agent` for a command a member wrote in a thread, or
 * `interactive` for an inline approval in an interactive thread.
 */
export type AuditSurface = CardSurface | "agent" | "interactive";

export type AuditEntryInput = {
  projectId: string;
  organizationId: string;
  agent: string;
  approverId: string;
  approverName: string | null;
  surface: AuditSurface;
  consent: "proposal" | "command" | "member" | "agent" | "approval";
  cardId?: string;
  threadId?: string;
  messageId?: string;
  operationId: string;
  params: Record<string, unknown>;
  before: unknown;
  after: unknown;
  outcome: "ok" | "failed";
  error?: string;
};

export type AuditEntry = AuditEntryInput & { id: string; createdAt: Date };

export interface AuditStore {
  record(entry: AuditEntryInput): Promise<AuditEntry>;
  listForCard(cardId: string): Promise<AuditEntry[]>;
}

type Db = ReturnType<typeof getDb>;
type Row = typeof agentAuditEntries.$inferSelect;

export function createDrizzleAuditStore(db: Db): AuditStore {
  return {
    async record(entry) {
      const [row] = await db
        .insert(agentAuditEntries)
        .values({
          ...entry,
          cardId: entry.cardId ?? null,
          threadId: entry.threadId ?? null,
          messageId: entry.messageId ?? null,
          error: entry.error ?? null,
        })
        .returning();
      return toEntry(row as Row);
    },

    async listForCard(cardId) {
      const rows = await db
        .select()
        .from(agentAuditEntries)
        .where(eq(agentAuditEntries.cardId, cardId))
        .orderBy(desc(agentAuditEntries.createdAt));
      return rows.map(toEntry);
    },
  };
}

function toEntry(row: Row): AuditEntry {
  return {
    id: row.id,
    projectId: row.projectId,
    organizationId: row.organizationId,
    agent: row.agent,
    approverId: row.approverId,
    approverName: row.approverName,
    surface: row.surface as AuditSurface,
    consent: row.consent as AuditEntry["consent"],
    ...(row.cardId ? { cardId: row.cardId } : {}),
    ...(row.threadId ? { threadId: row.threadId } : {}),
    ...(row.messageId ? { messageId: row.messageId } : {}),
    operationId: row.operationId,
    params: row.params as Record<string, unknown>,
    before: row.before,
    after: row.after,
    outcome: row.outcome as AuditEntry["outcome"],
    ...(row.error ? { error: row.error } : {}),
    createdAt: row.createdAt,
  };
}
