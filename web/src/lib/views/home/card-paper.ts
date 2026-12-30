import type { Paper } from "@ratel/design-system/paper";
import { liveShown } from "@/lib/views/fix-requests/card-visual";
import { isFixHandoff } from "@/lib/views/fix-requests/handoff";
import { type CardEvidenceInput, cardEvidence, formOf } from "./card-evidence";
import { cardTopic } from "./card-topic";
import type { NeedsYouCard } from "./needs-you";

/**
 * How the type of a card looks: the paper of its message, and the pictogram beside its word
 * (DESIGN.md, Papers). Pure, client-safe.
 *
 * - `indigo`: a change of the agent itself, such as a fix, a prompt or a model.
 * - `evergreen`: a change of code, also a fix that a coding agent makes; and the setup before the
 *   first run.
 * - `coral`: something is wrong now: an alert of a medium severity or more, or an update of a high
 *   one or more.
 * - `teal`: what a person watches, such as a quiet alert, a dashboard, or an update with a chart.
 * - `cream`: an answer or a decision; and the setup after the first run.
 * - `night`: an update that asks for nothing.
 */

export type CardPaperInput = Pick<
  NeedsYouCard,
  "kind" | "action" | "origin" | "visual" | "severity"
> &
  Partial<Pick<NeedsYouCard, "setup" | "fix">>;

/** The steps of the setup that come before the first run. */
const BEFORE_FIRST_RUN = new Set(["github", "traces"]);

export function cardPaper(card: CardPaperInput): Paper {
  return LOOK[lookOf(card)].paper;
}

/** The paper of a setup card: night until the first run, day after it. */
export const setupPaper = (mood: "night" | "sunrise"): Paper =>
  mood === "night" ? "evergreen" : "cream";

/** Five rows of five pixels; `#` is ink. */
export type Pictogram = readonly [string, string, string, string, string];

/** The type of a card as a shape: a color is never its only sign. */
export function cardPictogram(card: CardPaperInput): Pictogram {
  return PICTOGRAMS[LOOK[lookOf(card)].pictogram];
}

export const PICTOGRAMS = {
  /** A plus: something new in the agent. */
  change: ["..#..", "..#..", "#####", "..#..", "..#.."],
  bars: ["....#", "..#.#", "..#.#", "#.#.#", "#.#.#"],
  bell: [".###.", ".###.", ".###.", "#####", "..#.."],
  /** The prompt of a terminal. */
  prompt: ["#....", ".#...", "..#..", ".#...", "#.###"],
  question: ["###..", "...#.", ".##..", ".....", ".#..."],
  /** A plain tile: for information only. */
  tile: [".....", ".###.", ".###.", ".###.", "....."],
  /** The print of a paw: Ratel speaks about itself. */
  paw: [".#.#.", "#...#", "..#..", ".###.", ".###."],
} as const satisfies Record<string, Pictogram>;

type Look =
  | "change"
  | "code"
  | "alarm"
  | "alert"
  | "watch"
  | "question"
  | "trouble"
  | "update"
  | "night"
  | "day";

const LOOK: Record<Look, { paper: Paper; pictogram: keyof typeof PICTOGRAMS }> = {
  change: { paper: "indigo", pictogram: "change" },
  code: { paper: "evergreen", pictogram: "prompt" },
  alarm: { paper: "coral", pictogram: "bell" },
  alert: { paper: "teal", pictogram: "bell" },
  watch: { paper: "teal", pictogram: "bars" },
  question: { paper: "cream", pictogram: "question" },
  trouble: { paper: "coral", pictogram: "tile" },
  update: { paper: "night", pictogram: "tile" },
  night: { paper: "evergreen", pictogram: "paw" },
  day: { paper: "cream", pictogram: "paw" },
};

function lookOf(card: CardPaperInput): Look {
  if (card.setup) {
    return card.setup.progress && BEFORE_FIRST_RUN.has(card.setup.step) ? "night" : "day";
  }
  if (isFixHandoff(card.action) || card.fix?.handoff) return "code";
  const shows = (type: "fix" | "widget") => card.visual?.some((item) => item.type === type);
  if (card.fix || shows("fix")) return "change";
  const severe = card.severity === "high" || card.severity === "critical";
  switch (cardTopic(card).id) {
    case "agent":
      return "change";
    case "code":
      return "code";
    case "monitoring":
      if (!card.action || !isAlert(card.action.operationId)) return "watch";
      return severe || card.severity === "medium" ? "alarm" : "alert";
    case "answer":
    case "decision":
      return "question";
    default:
      if (severe) return "trouble";
      return shows("widget") ? "watch" : "update";
  }
}

const isAlert = (operationId: string) => /(^|_)alerts?(_|$)/.test(operationId);

type PictureInput = CardEvidenceInput & Partial<Pick<NeedsYouCard, "fix" | "setup">>;

/**
 * Whether the message has a picture, or the place of one until its data is read: known from the
 * card alone, so the place is there from the first frame.
 */
export function hasPicture(card: PictureInput): boolean {
  if (card.setup) return false;
  const plan = cardEvidence(card);
  switch (plan?.body.kind) {
    case "fix":
      return Boolean(card.fix && (card.fix.eval?.total || liveTrend(card.fix)));
    case "chart": {
      const widget = card.visual?.find((item) => item.type === "widget");
      if (widget?.type !== "widget") return false;
      const { chart = "line", query } = widget.definition;
      // One line cannot say several groups, and a text with no form has no known scale.
      return (chart === "line" || chart === "bar") && formOf(query)?.dimensions.length === 0;
    }
    case "run":
    case "runs":
    case "eval":
    case "alert":
      return true;
    default:
      return false;
  }
}

/** Whether the picture needs no read of the project: it is there with the message. */
export const drawnFromCard = (card: PictureInput): boolean =>
  hasPicture(card) && cardEvidence(card)?.body.kind === "fix";

/** The days of a fix's live figure, when they draw something. */
export function liveTrend(fix: NonNullable<NeedsYouCard["fix"]>): number[] | null {
  const points = liveShown(fix)?.points;
  return points && points.length > 1 ? points.map(({ value }) => value) : null;
}
