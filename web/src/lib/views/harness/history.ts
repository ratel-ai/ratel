import { type DecisionCode, isUnderFloor } from "./decide";
import { fmtPercent } from "./percent";
import type { HarnessDecisionRow, HarnessLiveTextRow } from "./schema";
import type { Sides } from "./track";
import type { CandidateKind } from "./types";

/** What Ratel saw, did and why, in words, for the Harness page and `list_harness_decisions`. Pure. */

export type Tone = "neutral" | "info" | "success" | "warning" | "danger";
export type HistoryItem = { key: string; at: Date; tone: Tone; text: string };

/** What became of a round that Ratel started. */
export type RoundEnd = {
  status: "open" | "stopped" | "completed";
  /** The pass rates of the test, when the new version is proven better. */
  better: { before: number | null; after: number | null } | null;
  waits: boolean;
  /** Its test could not tell if the new version helps. */
  isUntested: boolean;
  message: string | null;
};

/** The days that only follow a drop that the history tells already. */
const FOLLOW_UPS: ReadonlySet<DecisionCode> = new Set([
  "open_round",
  "result_waits",
  "comparing",
  "worse_live",
  "round_this_week",
]);
const QUIET: ReadonlySet<DecisionCode> = new Set(["normal", "too_few_tasks"]);

export function historyOf({
  decisions,
  rounds,
  lives,
}: {
  decisions: readonly HarnessDecisionRow[];
  rounds: ReadonlyMap<string, RoundEnd>;
  lives: readonly HarnessLiveTextRow[];
}): HistoryItem[] {
  return [...decisionItems(decisions, rounds), ...lives.flatMap(liveItems)].toSorted(
    (a, b) => b.at.getTime() - a.at.getTime(),
  );
}

function decisionItems(
  decisions: readonly HarnessDecisionRow[],
  rounds: ReadonlyMap<string, RoundEnd>,
): HistoryItem[] {
  const items: HistoryItem[] = [];
  let told: HarnessDecisionRow | null = null;
  for (const one of decisions.toSorted((a, b) => a.day.localeCompare(b.day))) {
    if (FOLLOW_UPS.has(one.code)) continue;
    const isSame = told?.code === one.code && told.part === one.part && !one.runId;
    const isQuiet = QUIET.has(one.code);
    // A quiet day is news only after a drop.
    if (isSame || (isQuiet && (!told || QUIET.has(told.code)))) continue;
    if (one.code === "too_few_tasks") continue;
    told = one;
    const round = one.runId ? rounds.get(one.runId) : undefined;
    items.push({
      key: `decision:${one.id}`,
      at: one.decidedAt,
      tone: isQuiet ? "success" : one.outcome === "started" ? "info" : "warning",
      text: isQuiet
        ? one.numbers.rules.some(isUnderFloor)
          ? "Quality does not fall any more, but it is still low."
          : "Quality is normal again."
        : [one.reason, round && roundText(round)].filter(Boolean).join(" "),
    });
  }
  return items;
}

function roundText({ status, better, waits, isUntested, message }: RoundEnd): string {
  if (status === "open") return "The round goes on.";
  if (status === "stopped") return `The round stopped. ${message ?? ""}`.trim();
  if (isUntested) return "The round wrote a new version, and Ratel could not test it. Look at it.";
  if (!better) return "The round found no better version, so nothing changes.";
  const passes = `The new version passes ${fmtPercent(better.after)} of the test, and the live one ${fmtPercent(better.before)}.`;
  return waits ? `${passes} It waits for you.` : passes;
}

const HOW: Record<HarnessLiveTextRow["how"], string> = {
  shipped: "",
  seen: " Ratel saw the copied text in your traces.",
  marked: " A person said that the copied text is live.",
};

function liveItems(live: HarnessLiveTextRow): HistoryItem[] {
  const { id, kind, how, liveAt, endedAt, endedHow } = live;
  const items: HistoryItem[] = [
    {
      key: `live:${id}`,
      at: liveAt,
      tone: live.verdict === "worse" ? "danger" : live.verdict === "better" ? "success" : "info",
      text: `The new ${kind} went live.${HOW[how]} ${effectText(live)}`,
    },
  ];
  if (endedAt && endedHow !== "replaced") {
    const text =
      endedHow === "gone"
        ? `The copied ${kind} is not in your traces any more.`
        : `A person took the new ${kind} back.`;
    items.push({ key: `ended:${id}`, at: endedAt, tone: "neutral", text });
  }
  return items;
}

function effectText({ verdict, sides, comparedAt, endedAt }: HarnessLiveTextRow): string {
  if (sides && verdict && verdict !== "not_enough_data") {
    const rates = ratesText(sides);
    if (verdict === "better") return `Live quality is better: ${rates}.`;
    if (verdict === "worse") return `Live quality is worse: ${rates}.`;
    return `No clear change in live quality: ${rates}.`;
  }
  return comparedAt || endedAt
    ? "Too few scored tasks show if it helped."
    : "Ratel compares the live quality before and after it.";
}

function ratesText({ before, after }: Sides): string {
  return `${fmtPercent(before.passRate)} of the tasks passed before, and ${fmtPercent(after.passRate)} after`;
}

/** A new text that is live, and what its comparison says until now. */
type LiveNow = Pick<HarnessLiveTextRow, "kind" | "liveAt" | "verdict" | "comparedAt">;

/** The state of a part in one line: what is true now, not only what the last look decided. */
export function statusOf({
  part,
  isOn,
  latest,
  isWorse,
  waits,
  round,
  live,
  lowRules = 0,
}: {
  part: CandidateKind;
  isOn: boolean;
  /** The newest decision. Null: Ratel did not look yet. */
  latest: Pick<HarnessDecisionRow, "code" | "part" | "reason" | "decidedAt"> | null;
  /** The new text of the part is live and worse. */
  isWorse: boolean;
  /** A tested version of the part waits for a person. */
  waits: boolean;
  /** The round that the newest decision started. */
  round?: RoundEnd | undefined;
  /** The newest text of Harness that is live, of any part: it changes the quality of the whole agent. */
  live?: LiveNow | undefined;
  /** The rules that the page warns about now. The status cannot say that all is normal with one. */
  lowRules?: number;
}): { tone: Tone; text: string } {
  if (isWorse) return { tone: "danger", text: `Live quality is worse with the new ${part}.` };
  if (!isOn) return { tone: "neutral", text: `Ratel does not train the ${part} by itself.` };
  if (waits) return { tone: "success", text: "A tested version waits for you." };
  // The last look is older than the new text, or only waits for its comparison.
  if (live && (!latest || latest.code === "comparing" || live.liveAt >= latest.decidedAt)) {
    return liveStatus(live);
  }
  if (!latest) return { tone: "neutral", text: "Ratel looks at the quality once a day." };
  if (latest.code === "started" && round) return roundStatus(round, latest.part ?? part);
  const short = SHORT[latest.code];
  if (latest.code === "normal") {
    if (lowRules > 0) {
      const low = lowRules === 1 ? "1 rule is low" : `${lowRules} rules are low`;
      return { tone: "warning", text: `Quality did not fall, but ${low}.` };
    }
    return { tone: "success", text: "Quality is normal. Nothing to do." };
  }
  return short ?? { tone: "warning", text: latest.reason };
}

function liveStatus({ kind, verdict, comparedAt }: LiveNow): { tone: Tone; text: string } {
  const is = `The new ${kind} is live`;
  if (verdict === "better") return { tone: "success", text: `${is}, and quality is better.` };
  if (verdict === "worse") return { tone: "danger", text: `${is}, and quality is worse.` };
  if (verdict === "no_change")
    return { tone: "neutral", text: `${is}. No clear change in quality.` };
  return comparedAt
    ? { tone: "neutral", text: `${is}. Too few scored tasks show if it helped.` }
    : { tone: "info", text: `${is}. Ratel compares the quality before and after it.` };
}

function roundStatus(
  { status, better, waits, isUntested }: RoundEnd,
  part: CandidateKind,
): { tone: Tone; text: string } {
  if (status === "open")
    return { tone: "info", text: `Quality fell. A round of the ${part} goes on.` };
  if (status === "stopped") return { tone: "warning", text: "Quality fell. The round stopped." };
  if (isUntested) {
    return {
      tone: "warning",
      text: "Quality fell. Ratel could not test its new version. Look at it.",
    };
  }
  if (!better) return { tone: "warning", text: "Quality fell. The round found no better version." };
  return waits
    ? { tone: "info", text: `Quality fell. A tested ${part} waits for you.` }
    : { tone: "warning", text: `Quality fell. The tested ${part} is not live.` };
}

const SHORT: Partial<Record<DecisionCode, { tone: Tone; text: string }>> = {
  too_few_tasks: { tone: "neutral", text: "Too few scored tasks this week to say how it goes." },
  started: { tone: "info", text: "Quality fell. Ratel started a round." },
  open_round: { tone: "info", text: "Quality fell. A round goes on." },
  comparing: { tone: "info", text: "Ratel compares the version that went live." },
  tool_errors: {
    tone: "warning",
    text: "Quality fell, but tool errors rose at the same time. No training.",
  },
  model_changed: {
    tone: "warning",
    text: "Quality fell, but the model changed at the same time. No training.",
  },
  tools_changed: {
    tone: "warning",
    text: "Quality fell, but the tools changed at the same time. No training.",
  },
  round_this_week: {
    tone: "neutral",
    text: "Quality is low. The last round is less than a week old.",
  },
  result_waits: { tone: "info", text: "Quality fell. A tested version waits for you." },
  no_gain_twice: {
    tone: "warning",
    text: "Quality is low, and two rounds found no gain. Ratel stopped.",
  },
  untested: {
    tone: "warning",
    text: "Quality is low, and Ratel could not test its last version. Look at it.",
  },
  over_month: {
    tone: "warning",
    text: "Quality fell, but a round does not fit in the monthly limit.",
  },
};
