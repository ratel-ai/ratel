import { fmtPercent } from "./percent";
import {
  DROP,
  FLOOR,
  MIN_SCORED,
  MODEL_SHARE,
  NEW_TOOL_SHARE,
  ONE_PLACE_SHARE,
  RECENT_DAYS,
  SIMILAR_FAILURES,
  SURE_Z,
  TOOL_ERRORS_ROSE,
} from "./thresholds";
import { compared, type Tally } from "./track";
import type { CandidateKind } from "./types";

/**
 * Whether the live quality really fell, what stops a round, and which part the cause points at
 * (ADR-0039, decision 19). Pure: `watch.ts` reads the facts and acts.
 */

/** `normal`: nothing to do. `waited`: a drop, but no round now. `blocked`: training cannot repair it. */
export type DecisionOutcome = "normal" | "started" | "blocked" | "waited";
export type DecisionCode =
  | "normal"
  | "too_few_tasks"
  | "too_few_rules"
  | "started"
  | "tool_errors"
  | "model_changed"
  | "tools_changed"
  | "part_off"
  | "no_prompt"
  | "many_prompts"
  | "open_round"
  | "result_waits"
  | "worse_live"
  | "comparing"
  | "round_this_week"
  | "no_gain_twice"
  | "untested"
  | "unknown_cost"
  | "over_month"
  | "not_allowed"
  | "not_started";

/** A number of now beside the one of the normal period. */
export type NowAndNormal = { recent: Tally; normal: Tally };
export type RuleLevel = NowAndNormal & { id: string; name: string };
/** The scored tasks of one topic or one tool. */
export type Place = { kind: "topic" | "tool"; key: string; name: string };
export type PlaceTally = Place & Tally;

export type DecisionNumbers = {
  rules: Array<RuleLevel & { fell: boolean }>;
  /** Where the failures are, when they are in one place. */
  place: (Place & { failures: number; share: number | null }) | null;
  /** The tasks with a tool call. One passes when no call failed. */
  toolErrors: NowAndNormal | null;
  /** They only confirm: no round starts on them alone. */
  confirms: { corrections: NowAndNormal; completed: NowAndNormal } | null;
};

/** A rule whose level is really lower: not a small change, and more than chance explains. */
export function fell({ recent, normal }: NowAndNormal): "drop" | "floor" | null {
  if (recent.passRate === null || recent.runs < MIN_SCORED) return null;
  const isDrop =
    normal.passRate !== null &&
    normal.runs >= MIN_SCORED &&
    normal.passRate - recent.passRate >= DROP &&
    compared(normal, recent, SURE_Z) === "worse";
  if (isDrop) return "drop";
  // A level beside a fixed one: a group of the same size exactly at the floor.
  const atFloor = { runs: recent.runs, passed: recent.runs * FLOOR, passRate: FLOOR };
  return compared(atFloor, recent, SURE_Z) === "worse" ? "floor" : null;
}

export type ChangeFacts = {
  toolErrors: NowAndNormal;
  models: Array<{ model: string } & NowAndNormal>;
  /** The tools that the agent called, with the tasks that have one: the last `NEW_TOOL_DAYS`, and before. */
  tools: Array<{ tool: string } & NowAndNormal>;
  /** What changed in the synced Catalog in the recent days. Null: nothing. */
  catalog: { added: string[]; removed: string[]; edited: string[] } | null;
};

export type Block = { code: "tool_errors" | "model_changed" | "tools_changed"; reason: string };

/** What else changed in the agent in that time. Training on it would learn the wrong lesson. */
export function blockOf({ toolErrors, models, tools, catalog }: ChangeFacts): Block | null {
  const { recent, normal } = toolErrors;
  const [now, then] = [failRate(recent), failRate(normal)];
  if (
    now !== null &&
    then !== null &&
    now - then >= TOOL_ERRORS_ROSE &&
    compared(normal, recent, SURE_Z) === "worse"
  ) {
    return {
      code: "tool_errors",
      reason: `Tool errors rose at the same time: from ${fmtPercent(then)} to ${fmtPercent(now)} of the tasks with a tool call. Look at the tools first. A new text cannot repair them.`,
    };
  }
  const moved = models
    .filter(({ recent, normal }) => recent.runs >= MIN_SCORED && normal.runs >= MIN_SCORED)
    .map(({ model, recent, normal }) => ({
      model,
      by: (recent.passRate ?? 0) - (normal.passRate ?? 0),
    }))
    .filter(({ by }) => Math.abs(by) >= MODEL_SHARE)
    .sort((a, b) => b.by - a.by);
  if (moved.length > 0) {
    const [more] = moved;
    const text =
      more && more.by > 0
        ? `The agent now runs more on ${more.model}`
        : `The agent now runs less on ${more?.model}`;
    return {
      code: "model_changed",
      reason: `${text}, and the quality fell at the same time. Check the model first.`,
    };
  }
  const changes = catalog
    ? [
        listed("added", catalog.added),
        listed("removed", catalog.removed),
        listed("edited", catalog.edited),
      ]
    : [];
  const fresh = tools
    .filter(
      ({ recent, normal }) =>
        normal.runs >= MIN_SCORED &&
        recent.runs >= MIN_SCORED &&
        normal.passed === 0 &&
        (recent.passRate ?? 0) >= NEW_TOOL_SHARE,
    )
    .map(({ tool }) => tool);
  const said = [...changes, catalog ? null : listed("new", fresh)].filter((text) => text !== null);
  if (said.length > 0) {
    return {
      code: "tools_changed",
      reason: `The tools of the agent changed in the same days (${said.join("; ")}). Check them first.`,
    };
  }
  return null;
}

const SHOWN_NAMES = 3;

function listed(what: string, names: readonly string[]): string | null {
  if (names.length === 0) return null;
  const more = names.length - SHOWN_NAMES;
  return `${what}: ${names.slice(0, SHOWN_NAMES).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** The scored tasks of a period, in all and by place. A task can have more than one tool. */
export type PlaceTallies = { total: Tally; places: PlaceTally[] };

export type Cause = {
  part: CandidateKind;
  place: DecisionNumbers["place"];
  failures: number;
};

/**
 * The part that the new failures point at. In one topic or one tool, a lesson about it helps: the
 * playbook. Spread over the topics, the agent as a whole changed: the prompt. New means above what the
 * same place had in the normal period, so that a topic that always fails more does not take the blame.
 */
export function causeOf(recent: PlaceTallies, normal: PlaceTallies): Cause {
  const usual = failRate(normal.total) ?? 0;
  const failures = recent.total.runs - recent.total.passed;
  const before = new Map(normal.places.map((one) => [placeId(one), one]));
  const excess = (now: Tally, then: Tally | undefined) =>
    // One more task at the usual level keeps a place with few tasks from a level of 0 or 1.
    now.runs -
    now.passed -
    now.runs * (((then?.runs ?? 0) - (then?.passed ?? 0) + usual) / ((then?.runs ?? 0) + 1));
  const all = excess(recent.total, normal.total);
  const [worst] = recent.places
    .filter((one) => isWorseThanRest(one, recent.total))
    .map((one) => ({ one, share: all > 0 ? excess(one, before.get(placeId(one))) / all : 0 }))
    .sort((a, b) => b.share - a.share || (a.one.kind === "topic" ? -1 : 1));
  if (!worst || worst.share < ONE_PLACE_SHARE) return { part: "prompt", place: null, failures };
  const { kind, key, name, runs, passed } = worst.one;
  const place = { kind, key, name, failures: runs - passed, share: Math.min(1, worst.share) };
  return { part: "playbook", place, failures };
}

/**
 * One topic or tool with many failures since the last round, and more than the other tasks have. The
 * count alone says little: each large topic of a healthy agent gets there with time.
 */
export function weakPlace({ total, places }: PlaceTallies): DecisionNumbers["place"] {
  const [worst] = places
    .filter(
      (one) => one.runs - one.passed >= SIMILAR_FAILURES && isWorseThanRest(one, total, SURE_Z),
    )
    .sort((a, b) => (failRate(b) ?? 0) - (failRate(a) ?? 0));
  if (!worst) return null;
  const { kind, key, name, runs, passed } = worst;
  return { kind, key, name, failures: runs - passed, share: null };
}

function isWorseThanRest(one: Tally, total: Tally, z?: number): boolean {
  const rest = tally(total.runs - one.runs, total.passed - one.passed);
  const [now, others] = [failRate(one), failRate(rest)];
  return (
    now !== null && others !== null && now - others >= DROP && compared(rest, one, z) === "worse"
  );
}

export function tally(runs: number, passed: number): Tally {
  return { runs, passed, passRate: runs > 0 ? passed / runs : null };
}

function failRate({ passRate }: Tally): number | null {
  return passRate === null ? null : 1 - passRate;
}

export function placeId({ kind, key }: Pick<Place, "kind" | "key">): string {
  return `${kind}:${key}`;
}

/** Whether the rule passes less than the floor now, also when chance can still explain it. */
export function isUnderFloor({ recent }: Pick<RuleLevel, "recent">): boolean {
  return recent.runs >= MIN_SCORED && recent.passRate !== null && recent.passRate < FLOOR;
}

/** Why Ratel does nothing about the rules that are under the floor. Empty: none is. */
export function underFloorText(rules: readonly RuleLevel[]): string {
  const said = rules
    .filter(isUnderFloor)
    .map(({ name, recent }) => `"${name}" passes ${fmtPercent(recent.passRate)}`);
  if (said.length === 0) return "";
  return `${said.join(", ")}. Ratel wants ${fmtPercent(FLOOR)}, but so few tasks do not prove that ${said.length === 1 ? "it is" : "they are"} lower.`;
}

/** What is lower, in words: first the rule that fell the most, then the ones only under the floor. */
export function dropText(rules: readonly RuleLevel[]): string {
  const change = ({ normal, recent }: RuleLevel) => (recent.passRate ?? 1) - (normal.passRate ?? 1);
  const drops = rules.filter((rule) => fell(rule) === "drop");
  const [first, ...others] = [
    ...drops.toSorted((a, b) => change(a) - change(b)),
    ...rules
      .filter((rule) => !drops.includes(rule))
      .toSorted((a, b) => (a.recent.passRate ?? 1) - (b.recent.passRate ?? 1)),
  ];
  if (!first) return "";
  const { name, recent, normal } = first;
  const said = drops.includes(first)
    ? `"${name}" fell from ${fmtPercent(normal.passRate)} to ${fmtPercent(recent.passRate)}`
    : `"${name}" passes only ${fmtPercent(recent.passRate)} in the last ${RECENT_DAYS} days, and Ratel wants ${fmtPercent(FLOOR)}`;
  if (others.length === 0) return `${said}.`;
  const many = others.length === 1 ? "rule" : "rules";
  if (drops.length === rules.length) return `${said}, and ${others.length} more ${many} fell.`;
  return `${said}, and ${others.length} more ${many} ${others.length === 1 ? "is" : "are"} too low.`;
}

/** Where the failures are, in words. */
export function causeText({ part, place }: Pick<Cause, "part" | "place">): string {
  if (!place) return "The failures are in many topics, which points at the prompt.";
  const where = place.kind === "topic" ? `the topic "${place.name}"` : `tasks with ${place.name}`;
  const what = place.share === null ? `${place.failures} failures are` : "Most new failures are";
  return `${what} in ${where}, which points at the ${part}.`;
}
