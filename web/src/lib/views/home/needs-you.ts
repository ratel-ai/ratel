import type { AgentBudgetAnswer } from "@/lib/contracts/entitlements";
import type { OnboardingPose } from "@/lib/contracts/onboarding-plan";
import type { FixCardVisual } from "@/lib/views/fix-requests/card-visual";
import type { PageEffect } from "./effects";

/**
 * The Overview's Needs you widget: the agent's cards for one member, in the order of spec 8.6.
 * The cards are the agents' (`lib/agents/cards`, a higher layer); the page and MCP read them and
 * hand them to the Overview's load as `NeedsYouLoader`. This file holds only their shape, and which
 * of them count as waiting.
 */

export type NeedsYouCardKind = "proposal" | "notification";
export type NeedsYouCardStatus =
  | "open"
  | "applying"
  | "resolved"
  | "failed"
  | "acknowledged"
  | "superseded"
  | "expired";
export type NeedsYouSeverity = "info" | "low" | "medium" | "high" | "critical";
export type NeedsYouAction = "accept" | "reject" | "ack" | "skip" | "defer";

/** One thing the console renders on a card: a widget definition, trace ids, an eval. */
export type NeedsYouVisual =
  | { type: "widget"; definition: Record<string, unknown> }
  | { type: "traces"; traceIds: string[] }
  | { type: "eval"; evalId: string; runId?: string }
  | { type: "fix"; fixId: string };

export type NeedsYouOrigin =
  | { kind: "request"; text: string; by: string | null; at: string }
  | {
      kind: "routine";
      name: string;
      trigger: "schedule" | "manual" | "event";
      event: string | null;
      at: string;
    };

/**
 * What a card of Ratel's own asks for: a page where the person does it, with the link's words. The
 * Overview draws the setup's cards in full; the other surfaces show their words and the link.
 */
export type NeedsYouSetup = {
  /** The step's id; `connect_github` for GitHub. */
  id: string;
  label: string;
  href: string;
  /** The step of the onboarding plan. */
  step: string;
  /** The line over the title. */
  topic: string[];
  /** The badger of the card, as the plan of the onboarding gives it; absent for none. */
  pose?: OnboardingPose;
  /** The project has its first run: each surface draws the card for the day, not for the night. */
  hasRun: boolean;
  /** Its place among the setup's cards; absent on a card that is not in the count. */
  progress?: {
    index: number;
    total: number;
    /** Each card of the count, in order. */
    states: ("done" | "running" | "todo" | "skipped")[];
  };
};

/** A card as the browser and an MCP client get it: dates as ISO strings. */
export type NeedsYouCard = {
  id: string;
  kind: NeedsYouCardKind;
  status: NeedsYouCardStatus;
  outcome: "accepted" | "rejected" | null;
  severity: NeedsYouSeverity;
  title: string;
  summary: string;
  why: string | null;
  evidence: Array<{ label: string; value?: string; traceIds?: string[] }>;
  visual: NeedsYouVisual[] | null;
  /** A proposal's operation call: shown as a diff. */
  action: { operationId: string; params: Record<string, unknown> } | null;
  /** Null for a card of Ratel's own (`setup`): no agent made it, so it has no thread. */
  threadId: string | null;
  /** The card's thread in the Agent tab: "Talk to the agent". */
  threadHref: string | null;
  findings: number;
  /** Who resolved it first, how (the card's status and outcome), where and when. */
  resolution: { by: string; name: string | null; via: "ui" | "slack" | "mcp"; at: string } | null;
  feedback: string | null;
  failure: string | null;
  myState: { status: string; deferredUntil: string | null } | null;
  actions: NeedsYouAction[];
  links: Array<{ fromCardId: string; toCardId: string; kind: "context_for" | "supersedes" }>;
  /** Where it comes from: the member's message that asked for it, or the routine that made it. */
  origin: NeedsYouOrigin | null;
  createdAt: string;
  updatedAt: string;
  /**
   * What the member reads, as a key (`contentKey`): Accept sends it back, and a card rewritten
   * since then is refused instead of applied.
   */
  seen: string;
  /** What the card touched once accepted, for the Overview's side column (`effects.ts`). */
  effects: PageEffect[];
  /**
   * The face of a card that asks about one fix (RTL-2306, `fixRequests`): its stage, its live
   * metric and its eval results. Null for every other card, and when the fix could not be read.
   */
  fix: FixCardVisual | null;
  /** The version that the card's "Approve & publish" made live; null for every other card. */
  published: { promptName: string; version: number } | null;
  /**
   * Ratel's own card, a step to set the project up or an offer (`agents/cards/setup.ts`): its link
   * is the primary button and Dismiss its only action. Null for every card of the agent.
   */
  setup: NeedsYouSetup | null;
};

/** The cards that count as waiting: all but Ratel's own, which ask for no decision. */
export function countedCards<T extends { setup?: NeedsYouSetup | null }>(cards: readonly T[]): T[] {
  return cards.filter((card) => !card.setup);
}

export type NeedsYou = {
  cards: NeedsYouCard[];
  settings: { showResolvedByOthers: boolean };
  /**
   * The member's agent limit (spec 9.1, 12.2): refused when a Free cap is full (the agent stopped,
   * the cards stay actionable), or allowed with a warning near a cap.
   */
  limit: AgentBudgetAnswer;
};

/** Reads the member's cards; the Overview's load calls it only when the widget is visible. */
export type NeedsYouLoader = () => Promise<NeedsYou>;
