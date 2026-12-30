/**
 * Every number that decides when Harness acts by itself (ADR-0039, decisions 18 to 20). Each one is a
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
/** The days between two rounds of a part. */
export const ROUND_EVERY_DAYS = 7;
/** After this many rounds of a part with no gain, Ratel waits until something changes. */
export const ROUNDS_WITHOUT_GAIN = 2;
