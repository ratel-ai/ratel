/**
 * Every number that decides when Harness acts by itself (ADR-0039, decisions 18 to 23). Each one is a
 * first guess: no data of a real project chose it. Change it here, and nowhere else.
 */

/** A part can be on only with this many approved eval rules: one rule is too easy to please. */
export const MIN_RULES = 3;
/** The monthly limit of a project until a person sets another one. */
export const DEFAULT_MONTHLY_LIMIT_USD = 25;
/** The highest limit that a person can set. It only stops a typing mistake. */
export const MAX_MONTHLY_LIMIT_USD = 10_000;
/** The live tasks that Harness scores in a UTC day, with every rule. */
export const LIVE_TASKS_A_DAY = 200;

/** The days of "now", and the days before them that give the normal level of a rule. */
export const RECENT_DAYS = 7;
export const NORMAL_DAYS = 28;
/** The fewest scored tasks of a rule in a period. Fewer say nothing. */
export const MIN_SCORED = 40;
/** A pass rate this far below its normal level is a drop. */
export const DROP = 0.05;
/** A pass rate below this is too low, whatever the normal level is. */
export const FLOOR = 0.8;
/**
 * How sure Ratel must be that chance alone does not make a difference, as a z value: 2.58 is 99%. It
 * asks each rule each day, so the usual 95% would see a drop where there is none too often.
 */
export const SURE_Z = 2.58;
/** This many failures in one topic or one tool since the last round are a weak point of the agent. */
export const SIMILAR_FAILURES = 20;
/** One topic or tool with this share of the new failures is their cause. Below it, they are spread. */
export const ONE_PLACE_SHARE = 0.6;
/** The share of tasks with a failed tool call that rose this much: look at the tool first. */
export const TOOL_ERRORS_ROSE = 0.05;
/** A model whose share of the tasks moved this much changed the agent. */
export const MODEL_SHARE = 0.2;
/** A tool first called in the last `NEW_TOOL_DAYS`, by this share of the tasks since then, is new. */
export const NEW_TOOL_SHARE = 0.1;
export const NEW_TOOL_DAYS = 14;
/**
 * A round of the stand-in agent that found no gain says nothing when a model made up this share of its
 * tool answers.
 */
export const MADE_UP_SHARE = 0.3;
/** The days between two rounds of a part. */
export const ROUND_EVERY_DAYS = 7;
/** After this many rounds of a part with no gain, Ratel waits until something changes. */
export const ROUNDS_WITHOUT_GAIN = 2;
/** The days after a round in which Ratel looks for its text in new traces. */
export const LOOK_DAYS = 60;
/** The minutes between two looks for a copied text. */
export const LOOK_EVERY_MINUTES = 10;
/** A copied text is live when this many new tasks have it: one can be a test. */
export const SEEN_TASKS = 3;
/** A copied text is gone when this many of the newest tasks do not have it, and this many hours went by. */
export const GONE_TASKS = 20;
export const GONE_HOURS = 24;
/** The newest tasks that one look reads, and the newest texts of a part that it looks for. */
export const LOOK_TASKS = 30;
export const LOOK_TEXTS = 3;
/** The share of the words of a text that a close copy keeps, in their order. */
export const CLOSE_KEPT = 0.9;
/** The days that the chart of live quality shows. */
export const CHART_DAYS = RECENT_DAYS + NORMAL_DAYS;
/** A day with fewer scored tasks is no point of the chart: one task would move it too much. */
export const CHART_MIN_TASKS = 5;
