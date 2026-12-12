/**
 * What the tucked-away floating agent says over its edge, besides the edge itself: the card toast
 * (a card landed while it was tucked away) and the context hints (one per kind of page, once). The
 * rules are here as plain data and functions: when each shows, which card a toast names, and the
 * toast's clock. The component only draws them.
 */

/**
 * The hints, each with its own signal of the page. Explore has three: it opens, a query fails, a
 * changed query runs the second time (`explore`).
 */
export type HintKind =
  | "explore-open"
  | "explore-failed"
  | "explore"
  | "trace-failed"
  | "eval-failed"
  | "dashboard-empty";

export type Hint = {
  /** The hint's words; "⌘E" is where the key is drawn. */
  text: string;
  /** What ⌘E puts in the agent's text box while the hint shows, not sent. */
  prompt: string;
};

/** Whether a hint may show now. */
export type HintGate = {
  tucked: boolean;
  /** The widget is open. */
  open: boolean;
  /** The cards that wait: the cards win over a hint. */
  cards: number;
  /** The card toast shows. */
  toast: boolean;
  /** The first-hide hint shows. */
  firstHide: boolean;
  /** This kind of hint showed before, in this browser. */
  seen: boolean;
  view: HintView;
};

/** The hints of one page view: those that showed, and whether the member closed one with x. */
export type HintView = { shown: readonly HintKind[]; dismissed: boolean };

/** Explore's runs of a changed query since the page opened. */
export type ExploreRuns = { last: string | null; runs: number };

/** The cards and the widget at one moment, for the card toast. */
export type CardMoment = { ids: readonly string[]; tucked: boolean; loaded: boolean };

/** The toast's time left; `since` is null while it is paused. */
export type Clock = { left: number; since: number | null };

export const HINTS: Readonly<Record<HintKind, Hint>> = {
  "explore-open": {
    text: "⌘E asks the agent to help you write a query.",
    prompt: "Help me write a query.",
  },
  "explore-failed": {
    text: "Query failed? ⌘E asks the agent to fix it.",
    prompt: "This query failed. Help me fix it.",
  },
  explore: {
    text: "Need help with this query? ⌘E asks the agent.",
    prompt: "Help me with this query.",
  },
  "trace-failed": {
    text: "⌘E asks the agent why this failed.",
    prompt: "Why did this trace fail?",
  },
  "eval-failed": { text: "⌘E asks the agent what broke.", prompt: "What broke in this eval run?" },
  "dashboard-empty": {
    text: "⌘E asks the agent to build it.",
    prompt: "Build this dashboard for me.",
  },
};
export const HINT_KINDS = Object.keys(HINTS) as HintKind[];

/** How long a hint shows, and how long after its signal it comes. */
export const HINT_MS = 6_000;
export const HINT_DELAY_MS = 1_200;
/** How long the card toast shows, and the least it gets again after a pause. */
export const TOAST_MS = 5_000;
export const TOAST_MIN_MS = 1_500;
/** Explore's hint comes on this run of a changed query. */
const EXPLORE_RUNS = 2;
const KEY_MARK = "⌘E";
/** Explore's hints: on each page view, not once per browser. */
const EXPLORE: ReadonlySet<HintKind> = new Set(["explore-open", "explore-failed", "explore"]);
/** After Explore's open hint, the first of these that fires shows, and the other is skipped. */
const EXPLORE_LATER: ReadonlySet<HintKind> = new Set(["explore-failed", "explore"]);

/**
 * Whether `kind` shows now: while the widget is tucked away and closed, never while cards wait or
 * the card toast shows. A page's hint shows once per kind in the browser and alone on its page
 * view. Explore's show on each page view: the open hint, then the first of a failed query and the
 * second change; x on one ends Explore's hints for the page view.
 */
export function hintAllowed(kind: HintKind, gate: HintGate): boolean {
  const quiet = gate.tucked && !gate.open && gate.cards === 0 && !gate.toast && !gate.firstHide;
  if (!quiet) return false;
  const { shown, dismissed } = gate.view;
  if (!EXPLORE.has(kind)) return !gate.seen && shown.length === 0;
  if (dismissed || shown.includes(kind)) return false;
  return !(EXPLORE_LATER.has(kind) && shown.some((other) => EXPLORE_LATER.has(other)));
}

/** Whether a hint of this kind is kept as seen in the browser. */
export function hintOnce(kind: HintKind): boolean {
  return !EXPLORE.has(kind);
}

/** What the card toast says over the card's title. */
export function toastHeading(cards: number): string {
  return cards > 1 ? `${cards} cards wait` : "A card waits";
}

/** A hint's words around its key, with the platform's key. */
export function hintWords(
  kind: HintKind,
  modKey: string | null,
): { before: string; key: string; after: string } {
  const text = HINTS[kind].text;
  const at = text.indexOf(KEY_MARK);
  return {
    before: text.slice(0, at).trim(),
    key: `${modKey ?? "⌘"}E`,
    after: text.slice(at + KEY_MARK.length).trim(),
  };
}

/** Where the browser keeps that a kind of hint showed. */
export function hintSeenKey(kind: HintKind): string {
  return `ratel:agent:hint-seen:${kind}`;
}

/**
 * One run of Explore's panels (`queries`, their queries as one text). The queries the page opened
 * with are not the member's run; each change after is one. The hint is offered on the second.
 */
export function exploreRun(
  state: ExploreRuns,
  queries: string,
): { next: ExploreRuns; offer: boolean } {
  if (state.last === null) return { next: { last: queries, runs: 0 }, offer: false };
  if (queries === state.last) return { next: state, offer: false };
  const runs = state.runs + 1;
  return { next: { last: queries, runs }, offer: runs === EXPLORE_RUNS };
}

/**
 * The card the toast names: the newest card that landed while the widget was tucked away. None
 * for the cards read at page load, which the edge tells about.
 */
export function arrivedCard(before: CardMoment, now: CardMoment): string | null {
  if (!before.loaded || !now.tucked) return null;
  const known = new Set(before.ids);
  return now.ids.find((id) => !known.has(id)) ?? null;
}

export function startClock(ms: number, now: number): Clock {
  return { left: ms, since: now };
}

export function clockLeft(clock: Clock, now: number): number {
  return clock.since === null ? clock.left : Math.max(0, clock.left - (now - clock.since));
}

/** The pointer or the focus is on the toast: its time stops. */
export function pauseClock(clock: Clock, now: number): Clock {
  return clock.since === null ? clock : { left: clockLeft(clock, now), since: null };
}

/** The pointer and the focus left: the time goes on, at least `TOAST_MIN_MS`. */
export function resumeClock(clock: Clock, now: number): Clock {
  return clock.since === null ? { left: Math.max(TOAST_MIN_MS, clock.left), since: now } : clock;
}
