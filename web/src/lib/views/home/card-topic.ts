import type { NeedsYouCard } from "./needs-you";

/**
 * What a card is about, for the small tag at its top and the tint of its surface. The topic comes
 * from the card's kind, the operation a proposal would run and where the card comes from:
 *
 * - `agent`: the proposal changes how the agent is set up (a prompt, a model, a skill, the memory,
 *   a routine, a catalog override, a tool description).
 * - `monitoring`: it changes what watches the agent (an alert, a dashboard, the Overview's layout,
 *   a scorer, a trace property, a health signal, an eval).
 * - `code`: it works on the repository (a repository, a code agent, a sandbox build), or a GitHub
 *   event made the card (a push, a pull request, a deployment).
 * - `answer`: a notification that answers a question the member asked in the background.
 * - `notification`: any other notification, information only.
 * - `decision`: any other proposal.
 * - `setup`: Ratel's own card, an offer to set something up.
 *
 * A proposal is named by what it changes, whatever led to it. Whether a card needs a decision is
 * not a topic: the card's primary button says so (`cardFace`).
 */

export type CardTopicId =
  | "notification"
  | "agent"
  | "monitoring"
  | "code"
  | "answer"
  | "decision"
  | "setup";

/** The icon's name; the component draws it. */
export type CardTopicIcon = "bell" | "sliders" | "activity" | "git" | "message" | "scale";

/** The tone of the tag and of the card's tint, a semantic token each. */
export type CardTopicTone = "neutral" | "violet" | "info" | "success" | "accent" | "warning";

export type CardTopic = {
  id: CardTopicId;
  /** One or two words. */
  label: string;
  icon: CardTopicIcon;
  tone: CardTopicTone;
};

export type CardTopicInput = Pick<NeedsYouCard, "kind" | "action" | "origin"> &
  Partial<Pick<NeedsYouCard, "setup">>;

const TOPICS: Record<CardTopicId, CardTopic> = {
  notification: { id: "notification", label: "Update", icon: "bell", tone: "neutral" },
  agent: { id: "agent", label: "Agent setup", icon: "sliders", tone: "violet" },
  monitoring: { id: "monitoring", label: "Monitoring", icon: "activity", tone: "info" },
  code: { id: "code", label: "Code change", icon: "git", tone: "success" },
  answer: { id: "answer", label: "Answer", icon: "message", tone: "accent" },
  decision: { id: "decision", label: "Decision", icon: "scale", tone: "warning" },
  setup: { id: "setup", label: "Setup", icon: "git", tone: "neutral" },
};

/** The words of an operation id that name what it changes, singular. The first match wins. */
const OPERATION_WORDS: ReadonlyArray<{ topic: CardTopicId; words: readonly string[] }> = [
  { topic: "code", words: ["repository", "sandbox", "code"] },
  {
    topic: "agent",
    words: ["prompt", "model", "skill", "memory", "routine", "catalog", "rewrite", "craft"],
  },
  {
    topic: "monitoring",
    words: ["alert", "dashboard", "overview", "scorer", "property", "health", "eval"],
  },
];

export function cardTopic(card: CardTopicInput): CardTopic {
  if (card.setup) return TOPICS.setup;
  if (card.kind === "proposal") {
    const changed = card.action ? operationTopic(card.action.operationId) : null;
    return TOPICS[changed ?? (fromGithub(card.origin) ? "code" : "decision")];
  }
  if (card.origin?.kind === "request") return TOPICS.answer;
  return TOPICS[fromGithub(card.origin) ? "code" : "notification"];
}

/** `change_task_scorer` is about a scorer: whole words of the id, never a part of a word. */
function operationTopic(operationId: string): CardTopicId | null {
  const words = new Set(operationId.split("_").map((word) => word.replace(/s$/, "")));
  return (
    OPERATION_WORDS.find((group) => group.words.some((word) => words.has(word)))?.topic ?? null
  );
}

/** A routine that a GitHub event started: a push, a pull request, a deployment, a check. */
function fromGithub(origin: CardTopicInput["origin"]): boolean {
  return origin?.kind === "routine" && origin.event?.startsWith("github.") === true;
}
