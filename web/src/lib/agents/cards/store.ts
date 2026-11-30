import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { agentCardLinks, agentCards } from "@/lib/agents/schema";
import type { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";
import {
  type CardKind,
  type CardLinkKind,
  type CardSeverity,
  type CardStatus,
  type CardSurface,
  decideFinding,
  LIVE_STATUSES,
  transition,
} from "./domain";
import type { Card, CardAction, CardEvidence, CardLinkRow, CardVisual } from "./types";

/**
 * Where the cards live. `recordFinding` is the one way a card is made: it locks the project row,
 * so the dedupe key, the daily cap and the minimum severity (`decideFinding`) are read and applied
 * in one transaction, and two findings at once never open two cards for one key or pass the cap.
 */

export type FindingInput = {
  projectId: string;
  organizationId: string;
  threadId: string;
  runJobId: string | null;
  kind: CardKind;
  severity: CardSeverity;
  title: string;
  summary: string;
  why?: string;
  evidence: CardEvidence;
  visual?: CardVisual;
  /** A proposal's operation call; absent for a notification. */
  action?: CardAction;
  dedupeKey?: string;
  /** Cards of the project that this card holds context for. */
  contextFor?: readonly string[];
  /** Cards of the project that this card takes the place of. */
  supersedes?: readonly string[];
};

export type FindingLimits = {
  dailyCap: number;
  minSeverity: CardSeverity;
  /** The start of the day that the cap counts. */
  dayStart: Date;
};

export type FindingResult =
  | { outcome: "created" | "updated"; card: Card }
  | { outcome: "unchanged"; card: Card; message: string }
  | { outcome: "refused"; reason: "below_min_severity" | "daily_cap"; message: string };

export interface CardStore {
  recordFinding(input: FindingInput, limits: FindingLimits): Promise<FindingResult>;
  getCard(projectId: string, cardId: string): Promise<Card | null>;
  listCards(
    projectId: string,
    options: { statuses?: readonly CardStatus[]; limit: number },
  ): Promise<Card[]>;
  listLinks(cardIds: readonly string[]): Promise<CardLinkRow[]>;
}

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type CardRow = typeof agentCards.$inferSelect;

export const APPLYING_MESSAGE =
  "A card with this dedupe key is being applied now. It was left as it is.";

export function createDrizzleCardStore(db: Db): CardStore {
  return {
    recordFinding: (input, limits) => db.transaction((tx) => recordFinding(tx, input, limits)),

    async getCard(projectId, cardId) {
      const [row] = await db
        .select()
        .from(agentCards)
        .where(and(eq(agentCards.id, cardId), eq(agentCards.projectId, projectId)));
      return row ? toCard(row) : null;
    },

    async listCards(projectId, { statuses, limit }) {
      const rows = await db
        .select()
        .from(agentCards)
        .where(
          and(
            eq(agentCards.projectId, projectId),
            statuses ? inArray(agentCards.status, [...statuses]) : undefined,
          ),
        )
        .orderBy(desc(agentCards.updatedAt), desc(agentCards.id))
        .limit(limit);
      return rows.map(toCard);
    },

    async listLinks(cardIds) {
      if (cardIds.length === 0) return [];
      const ids = [...cardIds];
      const rows = await db
        .select()
        .from(agentCardLinks)
        .where(
          sql`${inArray(agentCardLinks.fromCardId, ids)} or ${inArray(agentCardLinks.toCardId, ids)}`,
        );
      return rows.map((row) => ({
        fromCardId: row.fromCardId,
        toCardId: row.toCardId,
        kind: row.kind as CardLinkKind,
      }));
    },
  };
}

async function recordFinding(
  tx: Tx,
  input: FindingInput,
  limits: FindingLimits,
): Promise<FindingResult> {
  await tx
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, input.projectId))
    .for("update");

  const [live] = input.dedupeKey
    ? await tx
        .select()
        .from(agentCards)
        .where(
          and(
            eq(agentCards.projectId, input.projectId),
            eq(agentCards.dedupeKey, input.dedupeKey),
            inArray(agentCards.status, [...LIVE_STATUSES]),
          ),
        )
    : [];
  const [{ count } = { count: 0 }] = live
    ? []
    : await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(agentCards)
        .where(
          and(
            eq(agentCards.projectId, input.projectId),
            gte(agentCards.createdAt, limits.dayStart),
          ),
        );

  const decision = decideFinding({
    severity: input.severity,
    live: live ? { id: live.id, status: live.status as CardStatus } : undefined,
    createdToday: count,
    dailyCap: limits.dailyCap,
    minSeverity: limits.minSeverity,
  });

  switch (decision.action) {
    case "refuse":
      return { outcome: "refused", reason: decision.reason, message: decision.message };
    case "unchanged":
      return { outcome: "unchanged", card: toCard(live as CardRow), message: APPLYING_MESSAGE };
    case "update": {
      const [row] = await tx
        .update(agentCards)
        .set({
          ...content(input),
          findings: sql`${agentCards.findings} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(agentCards.id, decision.cardId))
        .returning();
      await link(tx, row as CardRow, input);
      return { outcome: "updated", card: toCard(row as CardRow) };
    }
    case "create": {
      const [row] = await tx
        .insert(agentCards)
        .values({
          projectId: input.projectId,
          organizationId: input.organizationId,
          threadId: input.threadId,
          runJobId: input.runJobId,
          dedupeKey: input.dedupeKey ?? null,
          ...content(input),
        })
        .returning();
      await link(tx, row as CardRow, input);
      return { outcome: "created", card: toCard(row as CardRow) };
    }
  }
}

/** What a finding writes on a card, new or updated. */
function content(input: FindingInput) {
  return {
    kind: input.kind,
    severity: input.severity,
    title: input.title,
    summary: input.summary,
    why: input.why ?? null,
    evidence: input.evidence,
    visual: input.visual ?? null,
    action: input.action ?? null,
  };
}

/** The finding's links, to cards of the same project only; a superseded card is closed. */
async function link(tx: Tx, card: CardRow, input: FindingInput): Promise<void> {
  const wanted: Array<{ toCardId: string; kind: CardLinkKind }> = [
    ...(input.contextFor ?? []).map((toCardId) => ({ toCardId, kind: "context_for" as const })),
    ...(input.supersedes ?? []).map((toCardId) => ({ toCardId, kind: "supersedes" as const })),
  ].filter((entry) => entry.toCardId !== card.id);
  if (wanted.length === 0) return;

  const targets = await tx
    .select()
    .from(agentCards)
    .where(
      and(
        eq(agentCards.projectId, card.projectId),
        inArray(
          agentCards.id,
          wanted.map((entry) => entry.toCardId),
        ),
      ),
    );
  const byId = new Map(targets.map((target) => [target.id, target]));
  const links = wanted.filter((entry) => byId.has(entry.toCardId));
  if (links.length === 0) return;
  await tx
    .insert(agentCardLinks)
    .values(links.map((entry) => ({ fromCardId: card.id, ...entry })))
    .onConflictDoNothing();

  for (const entry of links) {
    if (entry.kind !== "supersedes") continue;
    const target = toCard(byId.get(entry.toCardId) as CardRow);
    const next = transition(
      {
        kind: target.kind,
        status: target.status,
        outcome: target.outcome,
        resolution: null,
      },
      { type: "supersede" },
    );
    if (!next.ok) continue;
    await tx
      .update(agentCards)
      .set({ status: next.state.status, updatedAt: new Date() })
      .where(and(eq(agentCards.id, target.id), eq(agentCards.status, target.status)));
  }
}

export function toCard(row: CardRow): Card {
  return {
    id: row.id,
    projectId: row.projectId,
    organizationId: row.organizationId,
    agent: row.agent,
    kind: row.kind as CardKind,
    status: row.status as CardStatus,
    outcome: (row.outcome as Card["outcome"]) ?? null,
    severity: row.severity as CardSeverity,
    title: row.title,
    summary: row.summary,
    why: row.why,
    evidence: (row.evidence as CardEvidence) ?? [],
    visual: (row.visual as CardVisual | null) ?? null,
    action: (row.action as CardAction | null) ?? null,
    dedupeKey: row.dedupeKey,
    threadId: row.threadId,
    runJobId: row.runJobId,
    findings: row.findings,
    resolvedBy: row.resolvedBy,
    resolvedVia: (row.resolvedVia as CardSurface | null) ?? null,
    resolvedAt: row.resolvedAt,
    feedback: row.feedback,
    failure: row.failure,
    result: row.result,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
