import { createHash } from "node:crypto";

/**
 * The split of the new cases of a round (ADR-0039). Pure. All cases of one session are in one set, so
 * no method learns from the start of a conversation and is scored on its end. The test set is the
 * newest sessions that no round learned from: a candidate must work on what comes after the runs that
 * it learned from. Of the other cases, the round learns from at most `MAX_NEW_CASES`, the failed ones
 * first and then the newest, and the seed decides which of their sessions validate.
 */

/** The most cases that test: with both arms, a run needs at most 120 agent answers to test. */
export const MAX_TEST_CASES = 60;
export const MAX_VALIDATION_CASES = 20;
/** The new cases that one round learns from: its training and its validation cases together. */
export const MAX_NEW_CASES = 40;
/** The hard cases that a part keeps from its earlier rounds. */
export const MAX_SAVED_CASES = 20;
/**
 * What the best candidate runs before the test: the saved hard cases, a second try of the ones that it
 * failed, and the validation cases.
 */
export const MAX_CHECK_CASES = 30;
/** The share of the new cases that test, before whole sessions round it up. */
const TEST_SHARE = 0.6;

/** The fewest cases of each set. The test looks at its result first after 20 cases. */
export const MIN_CASES = { train: 5, validation: 3, test: 20 } as const;

export type SplitSets<T> = { train: T[]; validation: T[]; test: T[]; saved?: T[] };
/** What earlier rounds of the part left for this split. */
export type EarlierRounds = {
  /** The sessions that a training learned from: none of their cases tests. */
  learned: ReadonlySet<string>;
  /** How many saved hard cases the best candidate must pass. */
  saved: number;
};
export type SplitResult<T> =
  | { ok: true; sets: SplitSets<T> }
  | { ok: false; code: "too_few_cases"; message: string };

type Splittable = { id: string; sessionId: string; endedAt: Date; failed?: boolean };

/** The same cases and seed give the same sets, in any order of the input. */
export function splitCases<T extends Splittable>(
  cases: readonly T[],
  seed: string,
  { learned, saved }: EarlierRounds = { learned: new Set(), saved: 0 },
): SplitResult<T> {
  const oldestFirst = [...cases].sort(
    (a, b) => a.endedAt.getTime() - b.endedAt.getTime() || byText(a.id, b.id),
  );
  // A session is as new as its last case.
  const sessions = [...Map.groupBy(oldestFirst, ({ sessionId }) => sessionId).values()].sort(
    (a, b) => lastEnd(a) - lastEnd(b) || byText(sessionOf(a), sessionOf(b)),
  );
  const unseen = sessions.filter((session) => !learned.has(sessionOf(session)));
  const canTest = unseen.reduce((sum, session) => sum + session.length, 0);
  const test = take(
    unseen,
    Math.min(MAX_TEST_CASES, Math.max(MIN_CASES.test, Math.ceil(cases.length * TEST_SHARE))),
  );
  const inTest = new Set(test);
  const toLearn = oldestFirst
    .filter((one) => !inTest.has(one))
    .reverse()
    .sort((a, b) => Number(b.failed ?? false) - Number(a.failed ?? false))
    .slice(0, MAX_NEW_CASES);
  const shuffled = [...Map.groupBy(toLearn, ({ sessionId }) => sessionId).values()]
    .map((session) => ({ session, order: digest(seed, sessionOf(session)) }))
    .sort((a, b) => byText(a.order, b.order))
    .map(({ session }) => session);
  const wanted = Math.min(
    validationLimit(saved),
    Math.max(
      MIN_CASES.validation,
      Math.min(Math.floor(toLearn.length / 2), toLearn.length - MIN_CASES.train),
    ),
  );
  const validation: T[] = [];
  for (const session of shuffled) {
    if (validation.length >= wanted) break;
    // A long session can hold almost all cases: the method needs some too.
    const left = toLearn.length - validation.length - session.length;
    if (left >= MIN_CASES.train) validation.push(...session);
  }
  const inValidation = new Set(validation);
  const inTrain = new Set(toLearn.filter((one) => !inValidation.has(one)));
  const inOrder = (set: ReadonlySet<T>) => oldestFirst.filter((one) => set.has(one));
  const sets = withinLimits(
    { train: inOrder(inTrain), validation: inOrder(inValidation), test: inOrder(inTest) },
    saved,
  );
  const short = (["train", "validation", "test"] as const).filter(
    (name) => sets[name].length < MIN_CASES[name],
  );
  if (short.length === 0) return { ok: true, sets };
  const count = new Set(cases.map(({ sessionId }) => sessionId)).size;
  const needs = `at least ${MIN_CASES.train} cases to train, ${MIN_CASES.validation} to validate and ${MIN_CASES.test} to test`;
  return {
    ok: false,
    code: "too_few_cases",
    message: `The project has ${cases.length} unread cases in ${count} sessions, and ${canTest} of them can test: no round learned from their session. A run needs ${needs}, and a session is never in two sets. Wait for more traces.`,
  };
}

/**
 * A whole session can push a set over its limit. The oldest cases over it are in no set: in another
 * set they would be from the session that this one tests. Each set is the oldest case first.
 */
export function withinLimits<S extends SplitSets<unknown>>(
  sets: S,
  saved = sets.saved?.length ?? 0,
): S {
  const validation = sets.validation.slice(-validationLimit(saved));
  return {
    ...sets,
    train: sets.train.slice(-(MAX_NEW_CASES - validation.length)),
    validation,
    test: sets.test.slice(-MAX_TEST_CASES),
  };
}

/** The saved hard cases and the validation cases share one limit, so more of the first leave less. */
function validationLimit(saved: number): number {
  return Math.min(MAX_VALIDATION_CASES, MAX_CHECK_CASES - saved);
}

/** Takes whole sessions off the end of the list, until there are `wanted` cases. */
function take<T>(sessions: T[][], wanted: number): T[] {
  const taken: T[] = [];
  while (taken.length < wanted) {
    const session = sessions.pop();
    if (!session) break;
    taken.push(...session);
  }
  return taken;
}

function lastEnd(session: readonly Splittable[]): number {
  return session.at(-1)?.endedAt.getTime() ?? 0;
}

function sessionOf(session: readonly Splittable[]): string {
  return session[0]?.sessionId ?? "";
}

function digest(seed: string, sessionId: string): string {
  return createHash("sha256")
    .update(JSON.stringify([seed, sessionId]))
    .digest("hex");
}

/** Not `localeCompare`: the order must not depend on the machine. */
function byText(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
