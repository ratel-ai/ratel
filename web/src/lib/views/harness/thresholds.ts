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
