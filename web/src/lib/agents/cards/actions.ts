import type { AuditStore } from "@/lib/agents/audit/store";
import {
  type AgentAccessDeps,
  type AgentSubject,
  authorizeAgent,
} from "@/lib/agents/threads/actions";
import { parseProjectUuid } from "@/lib/console/scope/cookie";
import { DEFER_PRESETS, type DeferPreset, deferUntil } from "./defer";
import {
  type CardResolution,
  type CardStatus,
  type CardSurface,
  type MemberAction,
  memberActions,
  orderCards,
  type UserCardState,
  visibleTo,
} from "./domain";
import type { CardStore, ResolveResult, UserCardSettings } from "./store";
import type { Card, CardLinkRow } from "./types";

/**
 * What a member does with the cards of "Needs you" (spec 8.3 to 8.5), on the console and on MCP:
 * list them in the order of 8.6, read one, act on one (accept, reject with feedback, ack, skip,
 * defer), and choose whether cards that others resolved stay in the list.
 *
 * Accept moves the card to `applying` in one transaction (the first resolution wins), runs the
 * card's operation as the Project Agent, ends in `resolved` or `failed`, writes an audit entry with
 * the approver and the surface, and says how it went in the card's thread. Ack, skip and defer
 * change only the member's own list.
 */

export const MAX_FEEDBACK_LENGTH = 2_000;
const LIST_LIMIT = 100;
/** The statuses a list reads; superseded and expired cards leave every list. */
const LISTED: readonly CardStatus[] = ["open", "applying", "resolved", "failed", "acknowledged"];

export type ApplyResult = { ok: true; data: unknown } | { ok: false; message: string };

export interface CardActionDeps extends AgentAccessDeps {
  store: CardStore;
  audit: Pick<AuditStore, "record">;
  /** Run an accepted card's operation as the Project Agent. */
  applyOperation(card: Card): Promise<ApplyResult>;
  /** Write a line in the card's thread. */
  postToThread(card: Card, text: string): Promise<void>;
  surface: CardSurface;
  now(): Date;
}

/** A card as one member sees it: their own state and the actions that apply. */
export type CardView = Card & {
  myState: UserCardState | null;
  actions: MemberAction[];
  links: CardLinkRow[];
};

export type ListCardsResult =
  | { ok: true; cards: CardView[]; settings: UserCardSettings }
  | { ok: false; error: string };

export type CardResult = { ok: true; card: CardView } | { ok: false; error: string };

export type CardActionInput = {
  action: MemberAction;
  feedback?: string;
  defer?: { preset: DeferPreset; until?: string; timeZone?: string };
};

const INVALID = { ok: false, error: "The card request is invalid." } as const;
const MISSING = { ok: false, error: "This card does not exist." } as const;
const ACTIONS: readonly MemberAction[] = ["accept", "reject", "ack", "skip", "defer"];

/** The member's cards, in the order of spec 8.6. */
export async function listAgentCards(raw: unknown, deps: CardActionDeps): Promise<ListCardsResult> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps);
  if (!access.ok) return access;
  const { actor, projectId } = access.subject;
  const cards = await deps.store.listCards(projectId, { statuses: LISTED, limit: LIST_LIMIT });
  const ids = cards.map((card) => card.id);
  const [states, links, settings] = await Promise.all([
    deps.store.userStates(actor, ids),
    deps.store.listLinks(ids),
    deps.store.userSettings(actor),
  ]);
  const now = deps.now();
  const listed = cards.filter((card) => {
    if (!visibleTo(card, states.get(card.id), now)) return false;
    const byOther = card.resolvedBy !== null && card.resolvedBy !== actor && card.status !== "open";
    return settings.showResolvedByOthers || !byOther;
  });
  const ordered = orderCards(listed, links);
  return {
    ok: true,
    cards: ordered.map((card) => view(card, states.get(card.id), links)),
    settings,
  };
}

/** One card, also one the member skipped, acked or deferred. */
export async function readAgentCard(raw: unknown, deps: CardActionDeps): Promise<CardResult> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps);
  if (!access.ok) return access;
  const cardId = uuidOf(input.cardId);
  if (!cardId) return INVALID;
  return cardView(access.subject, cardId, deps);
}

/** Accept, reject with feedback, ack, skip or defer one card. */
export async function actOnAgentCard(raw: unknown, deps: CardActionDeps): Promise<CardResult> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps, { write: true });
  if (!access.ok) return access;
  const cardId = uuidOf(input.cardId);
  const action = ACTIONS.find((entry) => entry === input.action);
  if (!cardId || !action) return INVALID;
  const { subject } = access;
  const card = await deps.store.getCard(subject.projectId, cardId);
  if (!card) return MISSING;
  const actor = { by: subject.actor, name: subject.name, via: deps.surface, at: deps.now() };

  switch (action) {
    case "accept":
      return accept(subject, card, actor, deps);
    case "reject": {
      const feedback = typeof input.feedback === "string" ? input.feedback.trim() : "";
      if (feedback.length > MAX_FEEDBACK_LENGTH) {
        return { ok: false, error: `Feedback can have ${MAX_FEEDBACK_LENGTH} characters.` };
      }
      const rejected = await deps.store.resolve(subject.projectId, cardId, {
        type: "reject",
        ...actor,
        ...(feedback ? { feedback } : {}),
      });
      if (!rejected.ok) return refusal(rejected);
      await deps.postToThread(
        rejected.card,
        feedback
          ? `${subject.name} rejected this card: ${feedback}`
          : `${subject.name} rejected this card.`,
      );
      return cardView(subject, cardId, deps);
    }
    case "ack": {
      if (card.status === "open" && card.kind === "notification") {
        const acked = await deps.store.resolve(subject.projectId, cardId, {
          type: "ack",
          ...actor,
        });
        if (!acked.ok) return refusal(acked);
        return cardView(subject, cardId, deps);
      }
      if (!memberActions(card).includes("ack")) return notNow(card, "acked");
      await deps.store.setUserState(cardId, subject.actor, {
        status: "acked",
        deferredUntil: null,
      });
      return cardView(subject, cardId, deps);
    }
    case "skip": {
      if (!memberActions(card).includes("skip")) return notNow(card, "skipped");
      await deps.store.setUserState(cardId, subject.actor, {
        status: "skipped",
        deferredUntil: null,
      });
      return cardView(subject, cardId, deps);
    }
    case "defer": {
      if (!memberActions(card).includes("defer")) return notNow(card, "deferred");
      const defer = record(input.defer);
      const preset = DEFER_PRESETS.find((entry) => entry === defer.preset);
      if (!preset) return { ok: false, error: "Pick when the card comes back." };
      const until = deferUntil({
        preset,
        now: deps.now(),
        ...(typeof defer.timeZone === "string" ? { timeZone: defer.timeZone } : {}),
        ...(typeof defer.until === "string" ? { until: defer.until } : {}),
      });
      if (!until.ok) return until;
      await deps.store.setUserState(cardId, subject.actor, {
        status: "deferred",
        deferredUntil: until.until,
      });
      return cardView(subject, cardId, deps);
    }
  }
}

/** Show or hide the cards that other members resolved; on by default. */
export async function changeAgentCardSettings(
  raw: unknown,
  deps: CardActionDeps,
): Promise<{ ok: true; settings: UserCardSettings } | { ok: false; error: string }> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps, { write: true });
  if (!access.ok) return access;
  if (typeof input.showResolvedByOthers !== "boolean") return INVALID;
  const settings = { showResolvedByOthers: input.showResolvedByOthers };
  await deps.store.setUserSettings(access.subject.actor, settings);
  return { ok: true, settings };
}

/** The words for "already resolved by X": who, how, where and when. */
function alreadyResolvedText(resolution: CardResolution | null, status: CardStatus): string {
  if (!resolution) return `This card is ${status} already.`;
  const who = resolution.name ?? resolution.by;
  return `Already resolved by ${who}: ${resolution.how} ${SURFACE_WORDS[resolution.via]} at ${resolution.at.toISOString()}.`;
}

const SURFACE_WORDS: Record<CardSurface, string> = {
  ui: "in the console",
  slack: "in Slack",
  mcp: "through MCP",
};

async function accept(
  subject: AgentSubject,
  card: Card,
  actor: { by: string; name: string; via: CardSurface; at: Date },
  deps: CardActionDeps,
): Promise<CardResult> {
  if (card.kind === "proposal" && !card.action) {
    return { ok: false, error: "This proposal has no action to run." };
  }
  const accepted = await deps.store.resolve(subject.projectId, card.id, {
    type: "accept",
    ...actor,
  });
  if (!accepted.ok) return refusal(accepted);
  const action = accepted.card.action as NonNullable<Card["action"]>;

  let applied: ApplyResult;
  try {
    applied = await deps.applyOperation(accepted.card);
  } catch (error) {
    applied = {
      ok: false,
      message: error instanceof Error ? error.message : "The operation failed.",
    };
  }
  const finished = await deps.store.finishApply(
    card.id,
    applied.ok ? { ok: true, result: applied.data } : { ok: false, failure: applied.message },
  );
  await deps.audit.record({
    projectId: card.projectId,
    organizationId: card.organizationId,
    agent: card.agent,
    approverId: subject.actor,
    approverName: subject.name,
    surface: deps.surface,
    consent: "proposal",
    cardId: card.id,
    threadId: card.threadId,
    operationId: action.operationId,
    params: action.params,
    before: { status: accepted.before },
    after: { status: finished.status, ...(applied.ok ? { result: finished.result } : {}) },
    outcome: applied.ok ? "ok" : "failed",
    ...(applied.ok ? {} : { error: applied.message }),
  });
  await deps.postToThread(
    finished,
    applied.ok
      ? `${subject.name} accepted this card. ${action.operationId} ran as the Project Agent.`
      : `${subject.name} accepted this card, but ${action.operationId} failed: ${applied.message} Ask me to propose a fix and try again.`,
  );
  return cardView(subject, card.id, deps);
}

async function cardView(
  subject: AgentSubject,
  cardId: string,
  deps: CardActionDeps,
): Promise<CardResult> {
  const card = await deps.store.getCard(subject.projectId, cardId);
  if (!card) return MISSING;
  const [states, links] = await Promise.all([
    deps.store.userStates(subject.actor, [cardId]),
    deps.store.listLinks([cardId]),
  ]);
  return { ok: true, card: view(card, states.get(cardId), links) };
}

function view(
  card: Card,
  state: UserCardState | undefined,
  links: readonly CardLinkRow[],
): CardView {
  return {
    ...card,
    myState: state ?? null,
    actions: memberActions(card),
    links: links.filter((link) => link.fromCardId === card.id || link.toCardId === card.id),
  };
}

function refusal(result: Exclude<ResolveResult, { ok: true }>): { ok: false; error: string } {
  switch (result.reason) {
    case "already_resolved":
      return { ok: false, error: alreadyResolvedText(result.resolution, result.status) };
    case "not_applicable":
      return { ok: false, error: result.message };
    case "not_found":
      return MISSING;
  }
}

function notNow(card: Card, verb: string): { ok: false; error: string } {
  if (card.status === "applying")
    return { ok: false, error: "This card is being applied. Wait for its result." };
  if (card.status === "open")
    return { ok: false, error: "A proposal is accepted or rejected, not acked." };
  return { ok: false, error: `A ${card.status} card cannot be ${verb}.` };
}

function record(raw: unknown): Record<string, unknown> {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
}

function uuidOf(raw: unknown): string | null {
  return typeof raw === "string" ? parseProjectUuid(raw) : null;
}
