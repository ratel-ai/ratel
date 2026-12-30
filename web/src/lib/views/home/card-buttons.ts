import { isFixHandoff, isFixPublish } from "@/lib/views/fix-requests/handoff";
import type { NeedsYouAction, NeedsYouCard } from "./needs-you";

/**
 * What a card shows of its state and which buttons it has. The
 * buttons map to the card actions that exist: the primary = accept, named by what it does
 * (`acceptWords`: "Create alert"; "Accept" when the call has no short verb), Ok = ack, Not now = defer, Dismiss
 * = reject on an open proposal and skip otherwise, at once and with no reason asked. Reply writes
 * in the card's thread, in place, and is always there. Only the actions the member has (`card.actions`) give a button, so a
 * read-only surface (no actions) shows none.
 *
 * A card that asks a person to hand a fix to their coding agent (`isFixHandoff`) asks no approval:
 * it has no Accept (the hand-off copies the fix's prompt, on the card's fix face or on the fix's
 * panel), and its Dismiss is the member's own skip, so it never touches the fix's request. Once
 * done, it says "Handed off", never "Applying" or "Accepted": Ratel applies nothing.
 *
 * A card whose accept approves and publishes a tested Catalog prompt edit (`isFixPublish`) says so:
 * its primary button is "Apply fix" with the publication under the evidence, and once done it names
 * the version it made live.
 */

export type CardBadgeTone = "decide" | "quiet" | "progress" | "danger";

export type CardFace = {
  /**
   * A fix's hand-off (`isFixHandoff`) that this member can do from the card: its copy is the
   * primary button, and the copy accepts the card (`decide_fix_request` with `handed_off`).
   */
  handoff: { label: string; text: string } | null;
  /** The badge before the card's one sentence. */
  badge: { label: string; tone: CardBadgeTone };
  /** The one primary button. */
  primary: {
    /** What the press does ("Create alert"), "Accept" when the call has no short verb, or "Ok". */
    label: string;
    action: Extract<NeedsYouAction, "accept" | "ack">;
  } | null;
  dismiss: { action: Extract<NeedsYouAction, "reject" | "skip"> } | null;
  /** Not now: defer, with the presets. */
  notNow: boolean;
};

export function cardFace(
  card: Pick<
    NeedsYouCard,
    "kind" | "status" | "outcome" | "actions" | "resolution" | "action" | "fix" | "published"
  >,
): CardFace {
  const has = (action: NeedsYouAction) => card.actions.includes(action);
  if (isFixHandoff(card.action) && card.status === "open") {
    return {
      handoff: has("accept") ? (card.fix?.handoff ?? null) : null,
      badge: { label: "Hand it to your coding agent.", tone: "decide" },
      primary: null,
      dismiss: has("skip") ? { action: "skip" } : null,
      notNow: has("defer"),
    };
  }
  return {
    handoff: null,
    badge: isHandedOff(card)
      ? handedOffBadge(card)
      : card.published && card.status === "resolved"
        ? { label: `Published as v${card.published.version}.`, tone: "quiet" }
        : badgeOf(card),
    primary: has("accept")
      ? { label: (card.action && acceptWords(card.action).verb) ?? "Accept", action: "accept" }
      : has("ack")
        ? { label: "Ok", action: "ack" }
        : null,
    dismiss: has("reject") ? { action: "reject" } : has("skip") ? { action: "skip" } : null,
    notNow: has("defer"),
  };
}

/** The words of an open proposal's accept: the button's, and the line under the evidence. */
export type AcceptWords = {
  /** The button: a verb and its thing, "Create alert"; null when the call has no short one. */
  verb: string | null;
  /** Where the result goes or what happens next, never the button's words again; null for none. */
  next: string | null;
};

/** One source for both, so the button and the line under the evidence never say the same thing. */
export function acceptWords(call: {
  operationId: string;
  params: Record<string, unknown>;
}): AcceptWords {
  if (call.operationId === "decide_fix_request" && call.params.outcome === "approved") {
    return isFixPublish(call)
      ? {
          verb: "Apply fix",
          next: "It becomes the next live version of the prompt. Restore brings the old one back.",
        }
      : { verb: "Approve fix", next: "The fix page shows the next step." };
  }
  const { label, effect } = callText(call);
  if (effect) return { verb: null, next: effect };
  const done = verbOf(call);
  if (!done) {
    return { verb: null, next: `Accept runs: ${label.charAt(0).toLowerCase()}${label.slice(1)}.` };
  }
  const place = PLACES[done.thing];
  return {
    verb: `${done.verb} ${done.thing}`,
    next:
      SERVED.has(done.thing) && AGENT_GETS[done.verb]
        ? (AGENT_GETS[done.verb] ?? null)
        : !place
          ? null
          : done.verb === "Create" || done.verb === "Add"
            ? `${NEW_IN}${place}.`
            : done.verb === "Delete"
              ? `It leaves ${place}.`
              : `${SEEN_IN}${place}.`,
  };
}

/** The line of an accept says only where its result is, and nothing of what it does. */
export const saysOnlyPlace = ({ next }: AcceptWords): boolean =>
  next !== null && (next.startsWith(NEW_IN) || next.startsWith(SEEN_IN));

const NEW_IN = "You find it in ";
const SEEN_IN = "You see it in ";

/** How the card was resolved, before "by <name>": "Handed off" for a fix's hand-off. */
export function resolutionWord(
  card: Pick<NeedsYouCard, "status" | "outcome" | "action"> &
    Partial<Pick<NeedsYouCard, "published">>,
): string {
  if (card.status === "acknowledged") return "Acked";
  if (card.status === "failed") {
    if (isFixPublish(card.action)) return "Tried to approve & publish, but it failed,";
    return isFixHandoff(card.action)
      ? "Tried to hand off, but it failed,"
      : "Accepted, but it failed,";
  }
  if (card.outcome === "rejected") return "Rejected";
  if (card.published) return `Approved & published as v${card.published.version}`;
  return isHandedOff(card) ? "Handed off" : "Accepted";
}

/** A fix's hand-off that a person did (the card's accept), still being recorded or recorded. */
function isHandedOff(card: Pick<NeedsYouCard, "status" | "outcome" | "action">): boolean {
  return (
    isFixHandoff(card.action) &&
    card.outcome === "accepted" &&
    (card.status === "applying" || card.status === "resolved")
  );
}

function handedOffBadge(card: Pick<NeedsYouCard, "status">): CardFace["badge"] {
  return card.status === "applying"
    ? { label: "Handing off.", tone: "progress" }
    : { label: "Handed off.", tone: "quiet" };
}

function badgeOf(card: Pick<NeedsYouCard, "kind" | "status">): CardFace["badge"] {
  switch (card.status) {
    case "applying":
      return { label: "Applying.", tone: "progress" };
    case "failed":
      return { label: "It failed.", tone: "danger" };
    case "open":
      return card.kind === "proposal"
        ? { label: "Needs your decision.", tone: "decide" }
        : { label: "Nothing to decide.", tone: "quiet" };
    default:
      return card.kind === "proposal"
        ? { label: "Already decided.", tone: "quiet" }
        : { label: "Nothing to decide.", tone: "quiet" };
  }
}

/**
 * An operation id (`set_catalog_override`) as a short sentence for a person ("Set catalog
 * override"). The id itself stays in the diff, for whoever wants it.
 */
export function operationLabel(operationId: string): string {
  const words = operationId.split("_").filter(Boolean).join(" ");
  return words ? `${words[0]?.toUpperCase()}${words.slice(1)}` : "";
}

/** A call that waits for a person's decision, in plain words. */
export type CallText = {
  /** What the call does, as a short sentence with no full stop. */
  label: string;
  /** What changes after it; null when the operation has no words of its own. */
  effect: string | null;
};

export function callText(call: { operationId: string; params: Record<string, unknown> }): CallText {
  if (isFixPublish(call)) {
    return {
      label: "Approve & publish the prompt edit",
      effect:
        "Its tested candidate becomes the next live version of the prompt, and the release is recorded. Restore brings the old version back.",
    };
  }
  if (call.operationId === "decide_fix_request" && call.params.outcome === "handed_off") {
    return {
      label: "Hand the fix to your coding agent",
      effect:
        "It records who handed the fix off and when. The fix is Handed off until it is marked shipped.",
    };
  }
  return (
    (call.operationId === "change_attribute_mapping" ? mappingText(call.params) : null) ?? {
      label: operationLabel(call.operationId),
      effect: null,
    }
  );
}

/** The verb of a `change_*` call's `action`. Another one has no word that a button can hold. */
const ACTION_VERBS: Readonly<Record<string, string>> = {
  create: "Create",
  update: "Update",
  delete: "Delete",
  pause: "Pause",
  resume: "Resume",
  enable: "Enable",
  disable: "Disable",
  rename: "Rename",
};

/** The verb of an operation whose name starts with it. */
const NAME_VERBS: Readonly<Record<string, string>> = {
  create: "Create",
  edit: "Update",
  update: "Update",
  publish: "Publish",
  archive: "Archive",
  delete: "Delete",
  enable: "Enable",
  disable: "Disable",
  run: "Run",
  import: "Import",
};

/** Where the console shows a thing, as its navigation names the page. */
const PLACES: Readonly<Record<string, string>> = {
  alert: "Monitoring › Alerts",
  scorer: "Monitoring › Scorers",
  dashboard: "Dashboards",
  prompt: "Context › Prompts",
  skill: "Context › Tools & Skills",
  model: "Context › Models",
  routine: "Agent › Routines",
  "memory item": "Agent › Memory",
};

/** What the agent reads from the Catalog while it runs: a change of these can reach its users. */
const SERVED: ReadonlySet<string> = new Set(["prompt", "model", "skill", "skills"]);

const AGENT_GETS: Readonly<Record<string, string>> = {
  "Import and publish":
    "New ones go live. One that exists keeps its status, and a live one changes on the next check.",
  Import: "If one is published already, your agent gets the change on its next check.",
  Publish: "Your agent gets it on its next check.",
  Restore: "Your agent gets that version on its next check.",
  Update: "If it is published, your agent gets the change on its next check.",
  Archive: "Your agent no longer gets it from Ratel.",
};

/** The longest thing a button names, in words: "trace property". */
const THING_WORDS = 2;

function verbOf({
  operationId,
  params,
}: {
  operationId: string;
  params: Record<string, unknown>;
}): { verb: string; thing: string } | null {
  const [first = "", ...rest] = operationId.split("_");
  const words = rest[0] === "agent" && rest.length > 1 ? rest.slice(1) : rest;
  const verb = first === "change" ? ACTION_VERBS[String(params.action)] : NAME_VERBS[first];
  if (!verb || words.length === 0 || words.length > THING_WORDS) return null;
  const thing = words.join(" ");
  if (thing === "scorer" && verb === "Create") return { verb: "Add", thing };
  if (thing === "memory" && verb === "Delete") return { verb, thing: "memory item" };
  if (SERVED.has(thing)) {
    // A create can publish at once, and a publish can bring an old version back.
    if (verb === "Create" && publishes(params)) return { verb: "Publish", thing };
    if (verb === "Publish" && params.version !== undefined) return { verb: "Restore", thing };
  }
  // An import publishes a new skill that says so. One that exists keeps its own status.
  if (thing === "skills" && Array.isArray(params.skills) && params.skills.some(isPublished)) {
    return { verb: "Import and publish", thing };
  }
  return { verb, thing };
}

/** A create that publishes at once: `create_skill` holds its status in `skill`. */
function publishes(params: Record<string, unknown>): boolean {
  return isPublished(params) || isPublished(params.skill);
}

function isPublished(value: unknown): boolean {
  return (value as { status?: unknown } | null | undefined)?.status === "published";
}

/** `change_attribute_mapping` (ADR-0026); null for params that it would refuse. */
function mappingText(params: Record<string, unknown>): CallText | null {
  return params.concept === "session"
    ? sessionMappingText(params)
    : params.concept === "decision"
      ? decisionMappingText(params)
      : null;
}

function decisionMappingText({
  action,
  name: removed,
  decision,
}: Record<string, unknown>): CallText | null {
  const applies = "It applies at once, to the stored traces too. No trace changes.";
  if (action === "remove") {
    if (typeof removed !== "string" || !removed.trim()) return null;
    return {
      label: `Stop showing the decision ${removed.trim()}`,
      effect: `The session replay no longer shows ${removed.trim()} as a step. ${applies}`,
    };
  }
  if (action !== "set" || typeof decision !== "object" || decision === null) return null;
  const { name, after_tool: tool, ...fields } = decision as Record<string, unknown>;
  const keys = Object.values(fields).filter((key) => typeof key === "string");
  if (typeof name !== "string" || !name.trim() || keys.length === 0) return null;
  const place = typeof tool === "string" && tool.trim() ? `, after the call to ${tool.trim()}` : "";
  return {
    label: `Show the decision ${name.trim()} in the session replay`,
    effect: `The session replay shows ${name.trim()} as a step${place}. It reads ${keys.join(", ")}. This choice replaces an earlier one with the same name. ${applies}`,
  };
}

function sessionMappingText({ action, keys }: Record<string, unknown>): CallText | null {
  const applies = "It can take 1 minute to apply. The stored traces do not change.";
  if (action === "remove") {
    return {
      label: "Remove the custom session id",
      effect: `New traces get their session from the standard attributes, such as gen_ai.conversation.id. ${applies}`,
    };
  }
  if (action !== "set" || !Array.isArray(keys) || keys.length === 0) return null;
  if (!keys.every((key) => typeof key === "string")) return null;
  const named = keys.join(", then ");
  return {
    label: `Use ${named} as the session id`,
    effect: `New traces get their session from ${named}. A trace without it keeps its standard session id. This choice replaces each earlier custom attribute. ${applies}`,
  };
}
