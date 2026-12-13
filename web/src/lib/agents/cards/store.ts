import { and, desc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import {
  agentCardLinks,
  agentCards,
  agentCardUserStates,
  agentUserSettings,
} from "@/lib/agents/schema";
import type { getDb } from "@/lib/platform/db/client";
import { projects } from "@/lib/platform/projects/schema";
import {
  type CardEvent,
  type CardKind,
  type CardLinkKind,
  type CardResolution,
  type CardSeverity,
  type CardState,
  type CardStatus,
  type CardSurface,
  canonicalJson,
  contentKey,
  DONE_STATUSES,
  decideFinding,
  LIVE_STATUSES,
  transition,
  type UserCardState,
  type UserCardStatus,
} from "./domain";
import { type CardOrigin, pickOrigin } from "./origin";
import type { Card, CardAction, CardEvidence, CardLinkRow, CardVisual } from "./types";

/**
 * Where the cards live. `recordFinding` is the one way a card is made: it locks the project row,
 * so the dedupe key, the daily cap and the minimum severity (`decideFinding`) are read and applied
 * in one transaction, and two findings at once never open two cards for one key or pass the cap.
 * `resolve` locks the card row, so the first resolution wins and a second one reads it.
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
  /** The one member who sees the card (a card of a private thread); the project by default. */
  privateTo?: string | null;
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

/** A shared resolution: the event of a person, and what the card keeps with it. */
export type ResolveEvent = Extract<CardEvent, { type: "accept" | "reject" | "ack" }> & {
  feedback?: string;
  /** An accept's `contentKey` of the card the member read: a card changed since is refused. */
  seen?: string;
};

/** Why an accept of a card that changed since the member read it is refused. */
export const CARD_CHANGED = "This card changed since you read it. Read it again before you accept.";

export type ResolveResult =
  | { ok: true; card: Card; before: CardStatus }
  | { ok: false; reason: "already_resolved"; status: CardStatus; resolution: CardResolution | null }
  | { ok: false; reason: "not_applicable"; message: string }
  | { ok: false; reason: "not_found" };

/** An expire of an open card: refused for a card that waits for its result or is closed. */
export type ExpireResult =
  | { ok: true; card: Card }
  | { ok: false; reason: "already_resolved"; status: CardStatus; resolution: CardResolution | null }
  | { ok: false; reason: "not_applicable"; message: string }
  | { ok: false; reason: "not_found" };

export type ApplyOutcome = { ok: true; result: unknown } | { ok: false; failure: string };

export type UserCardSettings = { showResolvedByOthers: boolean };

/** Cards done in a window (`countDone`): all of them, and those accepted and applied. */
export type DoneCount = { done: number; applied: number };

export interface CardStore {
  recordFinding(input: FindingInput, limits: FindingLimits): Promise<FindingResult>;
  /** A person's accept, reject or ack, in one transaction with the card row locked. */
  resolve(projectId: string, cardId: string, event: ResolveEvent): Promise<ResolveResult>;
  /** Close a card whose finding is no longer true, with the card row locked. */
  expire(projectId: string, cardId: string): Promise<ExpireResult>;
  /** The end of an accepted card's operation: resolved, or failed with why. */
  finishApply(cardId: string, outcome: ApplyOutcome): Promise<Card>;
  setUserState(cardId: string, userId: string, state: UserCardState): Promise<void>;
  userStates(userId: string, cardIds: readonly string[]): Promise<Map<string, UserCardState>>;
  userSettings(userId: string): Promise<UserCardSettings>;
  setUserSettings(userId: string, settings: UserCardSettings): Promise<void>;
  getCard(projectId: string, cardId: string): Promise<Card | null>;
  /**
   * The ids of the project's cards that start with `shortId` (8 hex characters, lower case) and
   * that `viewer` sees. Two at most: enough to tell that the short id is ambiguous.
   */
  cardIdsByShortId(projectId: string, shortId: string, viewer: string): Promise<string[]>;
  /**
   * The project's cards that `viewer` sees: the shared ones and their own private ones. A null
   * viewer sees only the shared ones.
   */
  listCards(
    projectId: string,
    options: { statuses?: readonly CardStatus[]; limit: number; viewer: string | null },
  ): Promise<Card[]>;
  /**
   * How many of the project's cards that `viewer` sees were done in `[since, until)`, by when they
   * were done (`resolvedAt`, else `updatedAt`): every done card (`DONE_STATUSES`), and the ones
   * accepted and applied. Exact, with no list limit.
   */
  countDone(
    projectId: string,
    window: { since: Date; until: Date; viewer: string },
  ): Promise<DoneCount>;
  listLinks(cardIds: readonly string[]): Promise<CardLinkRow[]>;
  /** Where each card comes from (`origin.ts`), by card id; a card with none is absent. */
  origins(cardIds: readonly string[]): Promise<Map<string, CardOrigin>>;
}

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type CardRow = typeof agentCards.$inferSelect;

/** The result kept on a card; a larger one is replaced by a note. */
const MAX_RESULT_BYTES = 20_000;

export const APPLYING_MESSAGE =
  "A card with this dedupe key is being applied now. It was left as it is.";

export function createDrizzleCardStore(db: Db): CardStore {
  return {
    recordFinding: (input, limits) => db.transaction((tx) => recordFinding(tx, input, limits)),

    resolve: (projectId, cardId, event) =>
      db.transaction((tx) => resolve(tx, projectId, cardId, event)),

    expire: (projectId, cardId) => db.transaction((tx) => expire(tx, projectId, cardId)),

    finishApply: (cardId, outcome) =>
      db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(agentCards)
          .where(eq(agentCards.id, cardId))
          .for("update");
        if (!row) throw new Error(`card ${cardId} does not exist`);
        const next = transition(stateOf(row), { type: outcome.ok ? "applied" : "apply_failed" });
        if (!next.ok) throw new Error(`card ${cardId} is not applying`);
        const [updated] = await tx
          .update(agentCards)
          .set({
            status: next.state.status,
            ...(outcome.ok ? { result: keptResult(outcome.result) } : { failure: outcome.failure }),
            updatedAt: new Date(),
          })
          .where(eq(agentCards.id, cardId))
          .returning();
        // A failed card comes back to the member who accepted it.
        if (!outcome.ok && row.resolvedBy) {
          await upsertUserState(tx, cardId, row.resolvedBy, {
            status: "seen",
            deferredUntil: null,
          });
        }
        return toCard(updated as CardRow);
      }),

    setUserState: (cardId, userId, state) => upsertUserState(db, cardId, userId, state),

    async userStates(userId, cardIds) {
      if (cardIds.length === 0) return new Map();
      const rows = await db
        .select()
        .from(agentCardUserStates)
        .where(
          and(
            eq(agentCardUserStates.userId, userId),
            inArray(agentCardUserStates.cardId, [...cardIds]),
          ),
        );
      return new Map(
        rows.map((row) => [
          row.cardId,
          { status: row.status as UserCardStatus, deferredUntil: row.deferredUntil },
        ]),
      );
    },

    async userSettings(userId) {
      const [row] = await db
        .select()
        .from(agentUserSettings)
        .where(eq(agentUserSettings.userId, userId));
      return { showResolvedByOthers: row?.showResolvedByOthers ?? true };
    },

    async setUserSettings(userId, settings) {
      await db
        .insert(agentUserSettings)
        .values({ userId, ...settings })
        .onConflictDoUpdate({
          target: agentUserSettings.userId,
          set: { ...settings, updatedAt: new Date() },
        });
    },

    async getCard(projectId, cardId) {
      const [row] = await db
        .select()
        .from(agentCards)
        .where(and(eq(agentCards.id, cardId), eq(agentCards.projectId, projectId)));
      return row ? toCard(row) : null;
    },

    async cardIdsByShortId(projectId, shortId, viewer) {
      // A range on the primary key: every id that starts with the short id is between these two.
      const rows = await db
        .select({ id: agentCards.id })
        .from(agentCards)
        .where(
          and(
            eq(agentCards.projectId, projectId),
            gte(agentCards.id, `${shortId}-0000-0000-0000-000000000000`),
            lte(agentCards.id, `${shortId}-ffff-ffff-ffff-ffffffffffff`),
            or(isNull(agentCards.privateTo), eq(agentCards.privateTo, viewer)),
          ),
        )
        .limit(2);
      return rows.map((row) => row.id);
    },

    async listCards(projectId, { statuses, limit, viewer }) {
      const rows = await db
        .select()
        .from(agentCards)
        .where(
          and(
            eq(agentCards.projectId, projectId),
            statuses ? inArray(agentCards.status, [...statuses]) : undefined,
            viewer === null
              ? isNull(agentCards.privateTo)
              : or(isNull(agentCards.privateTo), eq(agentCards.privateTo, viewer)),
          ),
        )
        .orderBy(desc(agentCards.updatedAt), desc(agentCards.id))
        .limit(limit);
      return rows.map(toCard);
    },

    async countDone(projectId, { since, until, viewer }) {
      const doneAt = sql`coalesce(${agentCards.resolvedAt}, ${agentCards.updatedAt})`;
      const [row] = await db
        .select({
          done: sql<number>`count(*)::int`,
          applied: sql<number>`(count(*) filter (where ${agentCards.status} = 'resolved' and ${agentCards.outcome} = 'accepted'))::int`,
        })
        .from(agentCards)
        .where(
          and(
            eq(agentCards.projectId, projectId),
            inArray(agentCards.status, [...DONE_STATUSES]),
            or(isNull(agentCards.privateTo), eq(agentCards.privateTo, viewer)),
            sql`${doneAt} >= ${since.toISOString()}::timestamptz`,
            sql`${doneAt} < ${until.toISOString()}::timestamptz`,
          ),
        );
      return { done: row?.done ?? 0, applied: row?.applied ?? 0 };
    },

    async origins(cardIds) {
      if (cardIds.length === 0) return new Map();
      const ids = sql.join(
        cardIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      );
      const result = await db.execute(sql`
        select c.id,
          run.name as routine_name, run.trigger, run.run_key, run.triggers,
          run.created_at as routine_at,
          msg.parts, msg.author_name, msg.created_at as message_at
        from agent_cards c
        left join lateral (
          select r.name, r.triggers, rr.trigger, rr.run_key, rr.created_at
          from agent_routine_runs rr join agent_routines r on r.id = rr.routine_id
          where rr.thread_id = c.thread_id and rr.created_at <= c.created_at
          order by rr.created_at desc limit 1
        ) run on true
        left join lateral (
          select m.parts, m.author_name, m.created_at
          from agent_messages m
          where m.thread_id = c.thread_id and m.author = 'human' and m.created_at <= c.created_at
          order by m.created_at desc limit 1
        ) msg on true
        where c.id in (${ids})
      `);
      const origins = new Map<string, CardOrigin>();
      for (const row of result.rows as Record<string, unknown>[]) {
        const origin = pickOrigin(
          row.routine_name
            ? {
                name: String(row.routine_name),
                trigger: String(row.trigger),
                runKey: (row.run_key as string | null) ?? null,
                triggers: row.triggers,
                at: new Date(row.routine_at as string),
              }
            : null,
          row.message_at
            ? {
                parts: row.parts,
                by: (row.author_name as string | null) ?? null,
                at: new Date(row.message_at as string),
              }
            : null,
        );
        if (origin) origins.set(String(row.id), origin);
      }
      return origins;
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

async function resolve(
  tx: Tx,
  projectId: string,
  cardId: string,
  event: ResolveEvent,
): Promise<ResolveResult> {
  const [row] = await tx
    .select()
    .from(agentCards)
    .where(and(eq(agentCards.id, cardId), eq(agentCards.projectId, projectId)))
    .for("update");
  if (!row) return { ok: false, reason: "not_found" };
  if (event.type === "accept" && event.seen && event.seen !== contentKey(toCard(row))) {
    return { ok: false, reason: "not_applicable", message: CARD_CHANGED };
  }
  const next = transition(stateOf(row), event);
  if (!next.ok) return next;
  const resolution = next.state.resolution;
  const [updated] = await tx
    .update(agentCards)
    .set({
      status: next.state.status,
      outcome: next.state.outcome,
      resolvedBy: resolution?.by ?? null,
      resolvedByName: resolution?.name ?? null,
      resolvedVia: resolution?.via ?? null,
      resolvedAt: resolution?.at ?? null,
      ...(event.type === "reject" && event.feedback ? { feedback: event.feedback } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(agentCards.id, cardId), eq(agentCards.status, row.status)))
    .returning();
  await upsertUserState(tx, cardId, event.by, {
    status: event.type === "ack" ? "acked" : "resolved_by_me",
    deferredUntil: null,
  });
  return { ok: true, card: toCard(updated as CardRow), before: row.status as CardStatus };
}

async function expire(tx: Tx, projectId: string, cardId: string): Promise<ExpireResult> {
  const [row] = await tx
    .select()
    .from(agentCards)
    .where(and(eq(agentCards.id, cardId), eq(agentCards.projectId, projectId)))
    .for("update");
  if (!row) return { ok: false, reason: "not_found" };
  const next = transition(stateOf(row), { type: "expire" });
  if (!next.ok) return next;
  const [updated] = await tx
    .update(agentCards)
    .set({ status: next.state.status, updatedAt: new Date() })
    .where(eq(agentCards.id, cardId))
    .returning();
  return { ok: true, card: toCard(updated as CardRow) };
}

async function upsertUserState(
  db: Db | Tx,
  cardId: string,
  userId: string,
  state: UserCardState,
): Promise<void> {
  await db
    .insert(agentCardUserStates)
    .values({ cardId, userId, status: state.status, deferredUntil: state.deferredUntil })
    .onConflictDoUpdate({
      target: [agentCardUserStates.cardId, agentCardUserStates.userId],
      set: { status: state.status, deferredUntil: state.deferredUntil, updatedAt: new Date() },
    });
}

/** A row's shared state, as the state machine reads it. */
function stateOf(row: CardRow): CardState {
  return {
    kind: row.kind as CardKind,
    status: row.status as CardStatus,
    outcome: (row.outcome as CardState["outcome"]) ?? null,
    resolution: row.resolvedBy
      ? {
          by: row.resolvedBy,
          name: row.resolvedByName,
          via: row.resolvedVia as CardSurface,
          at: row.resolvedAt ?? row.updatedAt,
          how:
            row.status === "acknowledged"
              ? "acknowledged"
              : ((row.outcome ?? "accepted") as CardResolution["how"]),
        }
      : null,
  };
}

function keptResult(result: unknown): unknown {
  const json = JSON.stringify(result ?? null);
  return json.length > MAX_RESULT_BYTES
    ? { truncated: true, bytes: json.length }
    : (result ?? null);
}

async function recordFinding(
  tx: Tx,
  input: FindingInput,
  limits: FindingLimits,
): Promise<FindingResult> {
  // A private card dedupes only with its member's private cards, never with a shared one.
  const dedupeKey =
    input.dedupeKey && input.privateTo
      ? `private:${input.privateTo}:${input.dedupeKey}`
      : input.dedupeKey;
  await tx
    .select({ id: projects.id })
    .from(projects)
    .where(eq(projects.id, input.projectId))
    .for("update");

  const [live] = dedupeKey
    ? await tx
        .select()
        .from(agentCards)
        .where(
          and(
            eq(agentCards.projectId, input.projectId),
            eq(agentCards.dedupeKey, dedupeKey),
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
            // The cap is the routines': a member's private answers do not use it up.
            isNull(agentCards.privateTo),
          ),
        );

  const decision = decideFinding({
    severity: input.severity,
    live: live
      ? { id: live.id, status: live.status as CardStatus, sameCall: sameCall(live, input) }
      : undefined,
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
    case "supersede": {
      // The open card leaves first: its dedupe key is unique among live cards.
      const old = live as CardRow;
      await tx
        .update(agentCards)
        .set({ status: "superseded", updatedAt: new Date() })
        .where(and(eq(agentCards.id, old.id), eq(agentCards.status, "open")));
      const row = await insertCard(tx, input, dedupeKey);
      await tx
        .insert(agentCardLinks)
        .values({ fromCardId: row.id, toCardId: old.id, kind: "supersedes" })
        .onConflictDoNothing();
      await link(tx, row, input);
      return { outcome: "created", card: toCard(row) };
    }
    case "create": {
      const row = await insertCard(tx, input, dedupeKey);
      await link(tx, row, input);
      return { outcome: "created", card: toCard(row) };
    }
  }
}

async function insertCard(
  tx: Tx,
  input: FindingInput,
  dedupeKey: string | null | undefined,
): Promise<CardRow> {
  const [row] = await tx
    .insert(agentCards)
    .values({
      projectId: input.projectId,
      organizationId: input.organizationId,
      threadId: input.threadId,
      runJobId: input.runJobId,
      dedupeKey: dedupeKey ?? null,
      privateTo: input.privateTo ?? null,
      ...content(input),
    })
    .returning();
  return row as CardRow;
}

/** Whether a finding keeps the call of a live card: its kind, operation and params. */
function sameCall(live: CardRow, input: FindingInput): boolean {
  return (
    live.kind === input.kind && canonical(live.action ?? null) === canonical(input.action ?? null)
  );
}

const canonical = canonicalJson;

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
    const target = byId.get(entry.toCardId) as CardRow;
    const next = transition(stateOf(target), { type: "supersede" });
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
    resolvedByName: row.resolvedByName,
    resolvedVia: (row.resolvedVia as CardSurface | null) ?? null,
    resolvedAt: row.resolvedAt,
    feedback: row.feedback,
    failure: row.failure,
    result: row.result,
    privateTo: row.privateTo,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
