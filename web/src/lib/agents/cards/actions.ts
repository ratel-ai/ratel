import type { AuditStore } from "@/lib/agents/audit/store";
import type { CardSignal } from "@/lib/agents/memory/domain";
import {
  type AgentAccessDeps,
  type AgentSubject,
  authorizeAgent,
} from "@/lib/agents/threads/actions";
import { parseProjectUuid } from "@/lib/console/scope/cookie";
import { isFixHandoff, isFixPublish, publishedOf } from "@/lib/views/fix-requests/handoff";
import { SETUP_CARD_REFUSAL, type SetupCard } from "./connect-github";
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
import { type CardView, memberCards, view } from "./list";
import { cardShortId, isCardShortId } from "./prompt";
import type { CardStore, ResolveResult, UserCardSettings } from "./store";
import type { Card, CardLinkRow } from "./types";

/**
 * What a member does with the cards of "Needs you" (spec 8.3 to 8.5), on the console and on MCP:
 * list them in the order of 8.6, read one, act on one (accept, reject with feedback, ack, skip,
 * defer), and choose whether cards that others resolved stay in the list.
 *
 * Accept first checks that the approver could make the card's call directly (`rights.ts`), then
 * moves the card to `applying` in one transaction (the first resolution wins), runs the
 * card's operation as the Project Agent, ends in `resolved` or `failed`, writes an audit entry with
 * the approver and the surface, and says how it went in the card's thread. Ack, skip and defer
 * change only the member's own list. A reject, an accept and a skip become memory (`learn`).
 */

export const MAX_FEEDBACK_LENGTH = 2_000;

export type ApplyResult = { ok: true; data: unknown } | { ok: false; message: string };

export interface CardActionDeps extends AgentAccessDeps {
  store: CardStore;
  /** Ratel's own card in the member's list (`connect-github.ts`); absent: none. */
  setup?: SetupCard;
  audit: Pick<AuditStore, "record">;
  /**
   * Why this approver may not run the card's call, or null when they may (`rights.ts`). Asked
   * before the card leaves `open`, so a refusal leaves it for someone with the right.
   */
  checkApprover(card: Card, subject: AgentSubject): Promise<string | null>;
  /** Run an accepted card's operation as the Project Agent. */
  applyOperation(card: Card): Promise<ApplyResult>;
  /** Write a line in the card's thread. */
  postToThread(card: Card, text: string): Promise<void>;
  /** Keep what the member's answer teaches (spec 7): reject, accept and skip become memory. */
  learn?(signal: CardSignal): Promise<void>;
  /** A rejected card's own request, when it has one: a fix's request is rejected too (RTL-2302). */
  onRejected?(card: Card): Promise<void>;
  surface: CardSurface;
  /** Invalidates the pages that show the project's cards, after a member's answer or setting. */
  invalidate(projectId: string): void;
  now(): Date;
}

export type ListCardsResult =
  | { ok: true; cards: CardView[]; settings: UserCardSettings }
  | { ok: false; error: string };

export type CardResult = { ok: true; card: CardView } | { ok: false; error: string };

export type CardActionInput = {
  action: MemberAction;
  /** An accept's `seen` key of the card the member read: a card rewritten since is refused. */
  seen?: string;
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
  const { setup } = deps;
  const listed = await memberCards(
    deps.store,
    projectId,
    actor,
    deps.now(),
    setup && (() => setup.read(access.subject)),
  );
  return { ok: true, ...listed };
}

/** One card, also one the member skipped, acked or deferred. */
export async function readAgentCard(raw: unknown, deps: CardActionDeps): Promise<CardResult> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps);
  if (!access.ok) return access;
  if (namesSetupCard(input.cardId, deps)) return setupView(access.subject, deps);
  const found = await cardIdOf(input.cardId, access.subject, deps);
  if (!found.ok) return found;
  return cardView(access.subject, found.cardId, deps);
}

/** Accept, reject with feedback, ack, skip or defer one card. */
export async function actOnAgentCard(raw: unknown, deps: CardActionDeps): Promise<CardResult> {
  const input = record(raw);
  const access = await authorizeAgent(input.projectId, deps, { write: true });
  if (!access.ok) return access;
  const action = ACTIONS.find((entry) => entry === input.action);
  if (!action) return INVALID;
  const { subject } = access;
  const acted = await actAs(subject, action, input, deps);
  if (acted.ok) deps.invalidate(subject.projectId);
  return acted;
}

/** The member's answer on one card of their project. */
async function actAs(
  subject: AgentSubject,
  action: MemberAction,
  input: Record<string, unknown>,
  deps: CardActionDeps,
): Promise<CardResult> {
  if (namesSetupCard(input.cardId, deps)) {
    const shown = await setupView(subject, deps);
    if (!shown.ok) return shown;
    if (action !== "skip") return { ok: false, error: SETUP_CARD_REFUSAL };
    // The member's own choice about Ratel, not about a finding: no memory learns from it.
    await deps.setup?.dismiss(subject);
    return setupView(subject, deps);
  }
  const found = await cardIdOf(input.cardId, subject, deps);
  if (!found.ok) return found;
  const { cardId } = found;
  const card = seenBy(await deps.store.getCard(subject.projectId, cardId), subject.actor);
  if (!card) return MISSING;
  const actor = { by: subject.actor, name: subject.name, via: deps.surface, at: deps.now() };

  switch (action) {
    case "accept":
      return accept(subject, card, actor, deps, seenKey(input.seen));
    case "reject": {
      // A fix's hand-off asks no approval: Dismiss is the member's own skip, on every surface.
      if (card.status === "open" && !memberActions(card).includes("reject")) {
        return {
          ok: false,
          error:
            "A hand-off has nothing to reject. Dismiss it or defer it: it leaves only your list.",
        };
      }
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
      await deps.onRejected?.(rejected.card);
      await deps.learn?.({
        card: rejected.card,
        signal: "reject",
        actor: { id: subject.actor, name: subject.name },
        ...(feedback ? { feedback } : {}),
        now: actor.at,
      });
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
      await deps.learn?.({
        card,
        signal: "skip",
        actor: { id: subject.actor, name: subject.name },
        now: actor.at,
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
  deps.invalidate(access.subject.projectId);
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

/** Whether a request names Ratel's own card, by its full or its short id. */
function namesSetupCard(raw: unknown, deps: CardActionDeps): boolean {
  if (!deps.setup || typeof raw !== "string") return false;
  const id = raw.toLowerCase();
  return id === deps.setup.id || id === cardShortId(deps.setup.id);
}

async function setupView(subject: AgentSubject, deps: CardActionDeps): Promise<CardResult> {
  const card = await deps.setup?.read(subject);
  return card ? { ok: true, card } : MISSING;
}

/**
 * The id of the card a request names: a full id as it is, or the one card of the project whose id
 * starts with a short id (`prompt.ts`), among the cards the member sees. A short id that two cards
 * share is refused: the answer asks for the full id.
 */
async function cardIdOf(
  raw: unknown,
  subject: AgentSubject,
  deps: CardActionDeps,
): Promise<{ ok: true; cardId: string } | { ok: false; error: string }> {
  if (typeof raw !== "string") return INVALID;
  const full = parseProjectUuid(raw);
  if (full) return { ok: true, cardId: full };
  if (!isCardShortId(raw)) return INVALID;
  const shortId = raw.toLowerCase();
  const [cardId, second] = await deps.store.cardIdsByShortId(
    subject.projectId,
    shortId,
    subject.actor,
  );
  if (!cardId) return MISSING;
  if (second) {
    return {
      ok: false,
      error: `The short id ${shortId} is ambiguous: more than one card of this project starts with it. Use the full card id.`,
    };
  }
  return { ok: true, cardId };
}

async function accept(
  subject: AgentSubject,
  card: Card,
  actor: { by: string; name: string; via: CardSurface; at: Date },
  deps: CardActionDeps,
  seen: string | undefined,
): Promise<CardResult> {
  if (card.kind === "proposal" && !card.action) {
    return { ok: false, error: "This proposal has no action to run." };
  }
  if (card.status === "open") {
    const refused = await deps.checkApprover(card, subject);
    if (refused) return { ok: false, error: refused };
  }
  const accepted = await deps.store.resolve(subject.projectId, card.id, {
    type: "accept",
    ...actor,
    ...(seen ? { seen } : {}),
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
  if (applied.ok) {
    await deps.learn?.({
      card: finished,
      signal: "accept",
      actor: { id: subject.actor, name: subject.name },
      now: actor.at,
    });
  }
  await deps.postToThread(finished, threadLine(subject.name, action, applied));
  return cardView(subject, card.id, deps);
}

/** What the card's thread says after an accept: who, what ran, and how it went. */
function threadLine(
  name: string,
  action: NonNullable<Card["action"]>,
  applied: ApplyResult,
): string {
  if (isFixPublish(action)) {
    const published = applied.ok ? publishedOf(applied.data) : null;
    return applied.ok
      ? `${name} approved and published this prompt edit${published ? ` as ${published.promptName} v${published.version}` : ""}. Restore brings the old version back.`
      : `${name} tried to approve & publish this prompt edit, but it failed: ${applied.message} Nothing was published; the request is still open on the fix's panel.`;
  }
  return applied.ok
    ? isFixHandoff(action)
      ? `${name} handed the fix off to their coding agent. Ratel applies nothing: the fix is Handed off until it is marked shipped.`
      : `${name} accepted this card. ${action.operationId} ran as the Project Agent.`
    : isFixHandoff(action)
      ? `${name} tried to hand the fix off to their coding agent, but it failed: ${applied.message}`
      : `${name} accepted this card, but ${action.operationId} failed: ${applied.message} Ask me to propose a fix and try again.`;
}

async function cardView(
  subject: AgentSubject,
  cardId: string,
  deps: CardActionDeps,
): Promise<CardResult> {
  const card = seenBy(await deps.store.getCard(subject.projectId, cardId), subject.actor);
  if (!card) return MISSING;
  const [states, links, origins] = await Promise.all([
    deps.store.userStates(subject.actor, [cardId]),
    deps.store.listLinks([cardId]),
    deps.store.origins([cardId]),
  ]);
  return { ok: true, card: view(card, states.get(cardId), links, origins.get(cardId)) };
}

/** The card when the member sees it: a private card is its member's alone. */
function seenBy(card: Card | null, actor: string): Card | null {
  return card && (card.privateTo === null || card.privateTo === actor) ? card : null;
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

/** A `seen` key as a client sends it: a short token, else none (today's accept). */
function seenKey(raw: unknown): string | undefined {
  return typeof raw === "string" && /^[0-9a-z]{1,40}$/.test(raw) ? raw : undefined;
}

function record(raw: unknown): Record<string, unknown> {
  return typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
}
