/**
 * The cards of "Needs you" (spec section 8), as pure rules: the shared state machine of a card,
 * what one member sees of it, the order of a list, and the noise rules for a new finding. The
 * store (`store.ts`) applies them inside its transactions; nothing here reads a clock or a table.
 *
 * A card is per project. Its shared state is one of `open`, `applying`, `resolved` (accepted or
 * rejected), `failed`, `acknowledged` (a notification), `superseded` and `expired`. The first
 * resolution wins: a second one answers `already_resolved` with who resolved it, how and when.
 */

import { isFixHandoff } from "@/lib/views/fix-requests/handoff";

/** A proposal's call, as the member actions read it. */
type CardCall = { operationId: string; params: Record<string, unknown> };

export type CardKind = "proposal" | "notification";

/**
 * What a card asks for: a way to watch a problem (an alert, a scorer, a dashboard, a routine), any
 * other change (`fix`), or no operation at all (`notice`).
 */
export type CardType = "alert" | "scorer" | "dashboard" | "routine" | "fix" | "notice";

export type CardStatus =
  | "open"
  | "applying"
  | "resolved"
  | "failed"
  | "acknowledged"
  | "superseded"
  | "expired";

export type CardOutcome = "accepted" | "rejected";

export type CardSeverity = "info" | "low" | "medium" | "high" | "critical";

/** Where a person resolved a card: the console, Slack or an MCP client. */
export type CardSurface = "ui" | "slack" | "mcp";

export type CardLinkKind = "context_for" | "supersedes";

/** What one member did with a card; it changes only that member's list (D22). */
export type UserCardStatus =
  | "unseen"
  | "seen"
  | "deferred"
  | "skipped"
  | "acked"
  | "resolved_by_me";

export type UserCardState = { status: UserCardStatus; deferredUntil: Date | null };

/** Who resolved a card, how and when: what the other members see (8.5). */
export type CardResolution = {
  by: string;
  /** How the card shows the resolver: a name, an email, or a key. */
  name: string | null;
  via: CardSurface;
  at: Date;
  /** `accepted` or `rejected` for a proposal; `acknowledged` for a notification. */
  how: CardOutcome | "acknowledged";
};

/** The shared part of a card that the state machine reads and writes. */
export type CardState = {
  kind: CardKind;
  status: CardStatus;
  outcome: CardOutcome | null;
  resolution: CardResolution | null;
};

type Actor = { by: string; name: string | null; via: CardSurface; at: Date };

export type CardEvent =
  | ({ type: "accept" } & Actor)
  | ({ type: "reject" } & Actor)
  | ({ type: "ack" } & Actor)
  /** The accepted operation ran. */
  | { type: "applied" }
  /** The accepted operation failed; the card's thread explains why. */
  | { type: "apply_failed" }
  /** A newer card took this one's place. */
  | { type: "supersede" }
  /** Its evidence is no longer true. */
  | { type: "expire" };

export type TransitionResult =
  | { ok: true; state: CardState }
  | { ok: false; reason: "already_resolved"; resolution: CardResolution | null; status: CardStatus }
  | { ok: false; reason: "not_applicable"; message: string };

export const SEVERITIES: readonly CardSeverity[] = ["info", "low", "medium", "high", "critical"];

/** The operations that watch a problem and do not fix it. Any other operation of a card is a `fix`. */
const WATCH_OPERATIONS: Readonly<Record<string, CardType>> = {
  change_alert: "alert",
  change_scorer: "scorer",
  change_task_scorer: "scorer",
  change_dashboard: "dashboard",
  import_dashboard: "dashboard",
  create_agent_routine: "routine",
};

/** The statuses in which a card still waits for someone: a new finding updates it. */
export const LIVE_STATUSES: readonly CardStatus[] = ["open", "applying"];

/** The statuses that no event leaves. */
const FINAL_STATUSES: readonly CardStatus[] = ["resolved", "acknowledged", "superseded", "expired"];

/** Apply one event to a card's shared state. The first resolution wins. */
export function transition(state: CardState, event: CardEvent): TransitionResult {
  switch (event.type) {
    case "accept":
    case "reject": {
      if (state.kind !== "proposal") {
        return notApplicable(`A notification cannot be ${pastTense(event.type)}. Ack it.`);
      }
      if (state.status !== "open") return alreadyResolved(state);
      const outcome: CardOutcome = event.type === "accept" ? "accepted" : "rejected";
      const resolution = { ...actorOf(event), how: outcome };
      return event.type === "accept"
        ? ok({ ...state, status: "applying", outcome, resolution })
        : ok({ ...state, status: "resolved", outcome, resolution });
    }
    case "ack": {
      if (state.kind !== "notification") {
        return notApplicable("A proposal is accepted or rejected, not acked.");
      }
      if (state.status !== "open") return alreadyResolved(state);
      const resolution = { ...actorOf(event), how: "acknowledged" as const };
      return ok({ ...state, status: "acknowledged", resolution });
    }
    case "applied":
    case "apply_failed": {
      if (state.status !== "applying") {
        return notApplicable(
          `Only a card that is applying can be ${event.type.replace("_", " ")}.`,
        );
      }
      return ok({ ...state, status: event.type === "applied" ? "resolved" : "failed" });
    }
    case "supersede":
    case "expire": {
      if (state.status === "applying") {
        return notApplicable("A card that is applying waits for its result first.");
      }
      if (FINAL_STATUSES.includes(state.status)) return alreadyResolved(state);
      return ok({ ...state, status: event.type === "supersede" ? "superseded" : "expired" });
    }
  }
}

/** The type of a card, from its operation. */
export function cardTypeOf(action: { operationId: string } | null | undefined): CardType {
  if (!action) return "notice";
  return WATCH_OPERATIONS[action.operationId] ?? "fix";
}

/** Whether a card of this type only watches a problem. */
export function watches(type: CardType): boolean {
  return type !== "fix" && type !== "notice";
}

/** What a member can do with a card. */
export type MemberAction = "accept" | "reject" | "ack" | "skip" | "defer";

/**
 * The actions that apply to a card in its state (8.3): an open proposal is accepted or rejected,
 * an open notification acked; a card that is resolved, failed or acknowledged is acked by the
 * members who still see it. Skip and defer apply to any card that does not wait for its result.
 * A fix's hand-off (`isFixHandoff`) has nothing to reject: its accept is the hand-off.
 */
export function memberActions(
  card: Pick<CardState, "kind" | "status"> & { action?: CardCall | null },
): MemberAction[] {
  if (card.status === "applying" || card.status === "superseded" || card.status === "expired") {
    return [];
  }
  if (card.status === "open") {
    if (card.kind === "proposal" && isFixHandoff(card.action)) return ["accept", "skip", "defer"];
    return card.kind === "proposal"
      ? ["accept", "reject", "skip", "defer"]
      : ["ack", "skip", "defer"];
  }
  return ["ack", "skip", "defer"];
}

/** Whether a card is in one member's list now (skip, ack and defer are per member). */
export function visibleTo(
  card: Pick<CardState, "status">,
  userState: UserCardState | undefined,
  now: Date,
): boolean {
  if (card.status === "superseded" || card.status === "expired") return false;
  if (!userState) return true;
  switch (userState.status) {
    case "skipped":
    case "acked":
    case "resolved_by_me":
      return false;
    case "deferred":
      return userState.deferredUntil === null || userState.deferredUntil <= now;
    default:
      return true;
  }
}

/** A card as the ordering reads it. */
export type OrderableCard = {
  id: string;
  kind: CardKind;
  status: CardStatus;
  severity: CardSeverity;
  /** The last time a finding made or updated it. */
  updatedAt: Date;
};

export type CardLink = { fromCardId: string; toCardId: string; kind: CardLinkKind };

/** Whether a card waits for a decision: an open proposal (8.6). */
export function isActionable(card: Pick<OrderableCard, "kind" | "status">): boolean {
  return card.kind === "proposal" && card.status === "open";
}

/**
 * The order of a list (8.6): open proposals first, then ack-only cards; inside a group, severity,
 * then recency. An ack-only card that is context for an open proposal sorts right after it, after
 * the first such proposal when it is context for several.
 */
export function orderCards<T extends OrderableCard>(
  cards: readonly T[],
  links: readonly CardLink[],
): T[] {
  const byRank = [...cards].sort(compareCards);
  const actionable = byRank.filter(isActionable);
  const ackOnly = byRank.filter((card) => !isActionable(card));
  const ackOnlyIds = new Set(ackOnly.map((card) => card.id));
  const contextOf = new Map<string, T[]>();
  const placed = new Set<string>();
  const byId = new Map(cards.map((card) => [card.id, card]));

  for (const target of actionable) {
    const context = links
      .filter(
        (link) =>
          link.kind === "context_for" &&
          link.toCardId === target.id &&
          ackOnlyIds.has(link.fromCardId),
      )
      .map((link) => byId.get(link.fromCardId))
      .filter((card): card is T => card !== undefined && !placed.has(card.id))
      .sort(compareCards);
    for (const card of context) placed.add(card.id);
    contextOf.set(target.id, context);
  }

  return [
    ...actionable.flatMap((card) => [card, ...(contextOf.get(card.id) ?? [])]),
    ...ackOnly.filter((card) => !placed.has(card.id)),
  ];
}

/** Whether a severity is at least the minimum. */
export function meetsSeverity(severity: CardSeverity, minimum: CardSeverity): boolean {
  return SEVERITIES.indexOf(severity) >= SEVERITIES.indexOf(minimum);
}

export type FindingDecision =
  | { action: "update"; cardId: string }
  | { action: "supersede"; cardId: string }
  | { action: "unchanged"; cardId: string; reason: "applying" }
  | { action: "create" }
  | { action: "refuse"; reason: "below_min_severity" | "daily_cap"; message: string };

/**
 * What a new finding does (8.7): it updates the live card with its dedupe key, leaves one that is
 * applying as it is, and otherwise opens a card only at the minimum severity and under the
 * project's daily cap. An update never changes what a member would accept: a finding with another
 * call (kind, operation or params) supersedes the open card with a new one.
 */
export function decideFinding(input: {
  severity: CardSeverity;
  /** The live card with the same dedupe key; `sameCall` when the finding keeps its call. */
  live: { id: string; status: CardStatus; sameCall: boolean } | undefined;
  createdToday: number;
  dailyCap: number;
  minSeverity: CardSeverity;
}): FindingDecision {
  if (input.live) {
    if (input.live.status === "applying") {
      return { action: "unchanged", cardId: input.live.id, reason: "applying" };
    }
    return input.live.sameCall
      ? { action: "update", cardId: input.live.id }
      : { action: "supersede", cardId: input.live.id };
  }
  if (!meetsSeverity(input.severity, input.minSeverity)) {
    return {
      action: "refuse",
      reason: "below_min_severity",
      message: `The project opens cards from severity ${input.minSeverity}; this one is ${input.severity}. No card was made.`,
    };
  }
  if (input.createdToday >= input.dailyCap) {
    return {
      action: "refuse",
      reason: "daily_cap",
      message: `The project reached its cap of ${input.dailyCap} new cards today. No card was made; put the finding in the thread instead.`,
    };
  }
  return { action: "create" };
}

function compareCards(a: OrderableCard, b: OrderableCard): number {
  const bySeverity = SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity);
  if (bySeverity !== 0) return bySeverity;
  return b.updatedAt.getTime() - a.updatedAt.getTime();
}

function actorOf(event: Actor): Omit<CardResolution, "how"> {
  return { by: event.by, name: event.name, via: event.via, at: event.at };
}

function ok(state: CardState): TransitionResult {
  return { ok: true, state };
}

function alreadyResolved(state: CardState): TransitionResult {
  return {
    ok: false,
    reason: "already_resolved",
    resolution: state.resolution,
    status: state.status,
  };
}

function notApplicable(message: string): TransitionResult {
  return { ok: false, reason: "not_applicable", message };
}

function pastTense(type: "accept" | "reject"): string {
  return type === "accept" ? "accepted" : "rejected";
}

/**
 * What a member read on a card, as a short key: its kind, words and call (the params in any key
 * order). Accept may carry the key it read; a card whose key differs by then changed under the
 * member's eyes (a finding rewrote it), and is refused instead of applied. The count of findings,
 * the severity and the dates are not part of it.
 */
export function contentKey(card: {
  kind: string;
  title: string;
  summary: string;
  why: string | null;
  action: { operationId: string; params: Record<string, unknown> } | null;
}): string {
  const text = canonicalJson([card.kind, card.title, card.summary, card.why, card.action]);
  // FNV-1a, 32 bits: a fingerprint to compare, not a secret.
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `${hash.toString(16).padStart(8, "0")}${text.length.toString(36)}`;
}

/** JSON with sorted keys: jsonb does not keep the key order. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1)))
      : inner,
  );
}
