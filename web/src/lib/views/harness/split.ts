import { createHash } from "node:crypto";

/**
 * The split of the cases (ADR-0039). Pure. All cases of one session are in one set, so no method
 * learns from the start of a conversation and is scored on its end. The test set is the newest
 * sessions: a candidate must work on what comes after the runs that it learned from. The seed
 * decides which of the other sessions validate.
 */

/** The most cases that a set scores: with both arms, a run needs at most 120 agent answers to test. */
export const MAX_TEST_CASES = 60;
export const MAX_VALIDATION_CASES = 20;
/** The share of the cases of a set, before whole sessions round it up. */
const TEST_SHARE = 0.3;
const VALIDATION_SHARE = 0.2;

/** The fewest cases of each set. With less, one case decides a result. */
export const MIN_CASES = { train: 5, validation: 3, test: 5 } as const;

export type SplitSets<T> = { train: T[]; validation: T[]; test: T[] };
export type SplitResult<T> =
  | { ok: true; sets: SplitSets<T> }
  | { ok: false; code: "too_few_cases"; message: string };

type Splittable = { id: string; sessionId: string; endedAt: Date };

/** The same cases and seed give the same sets, in any order of the input. */
export function splitCases<T extends Splittable>(
  cases: readonly T[],
  seed: string,
): SplitResult<T> {
  const oldestFirst = [...cases].sort(
    (a, b) => a.endedAt.getTime() - b.endedAt.getTime() || byText(a.id, b.id),
  );
  // A session is as new as its last case.
  const sessions = [...Map.groupBy(oldestFirst, ({ sessionId }) => sessionId).values()].sort(
    (a, b) => lastEnd(a) - lastEnd(b) || byText(sessionOf(a), sessionOf(b)),
  );
  const test = take(
    sessions,
    Math.min(MAX_TEST_CASES, Math.max(MIN_CASES.test, Math.ceil(cases.length * TEST_SHARE))),
  );
  const shuffled = sessions
    .map((session) => ({ session, order: digest(seed, sessionOf(session)) }))
    .sort((a, b) => byText(a.order, b.order))
    .map(({ session }) => session);
  const validation = take(
    shuffled,
    Math.min(
      MAX_VALIDATION_CASES,
      Math.max(MIN_CASES.validation, Math.ceil(cases.length * VALIDATION_SHARE)),
    ),
  );
  const chosen = new Set([...test, ...validation]);
  const inOrder = (keep: (one: T) => boolean) => oldestFirst.filter(keep);
  const inTest = new Set(test);
  const inValidation = new Set(validation);
  const sets = withinLimits({
    train: inOrder((one) => !chosen.has(one)),
    validation: inOrder((one) => inValidation.has(one)),
    test: inOrder((one) => inTest.has(one)),
  });
  const short = (["train", "validation", "test"] as const).filter(
    (name) => sets[name].length < MIN_CASES[name],
  );
  if (short.length === 0) return { ok: true, sets };
  const count = new Set(cases.map(({ sessionId }) => sessionId)).size;
  const needs = `at least ${MIN_CASES.train} cases to train, ${MIN_CASES.validation} to validate and ${MIN_CASES.test} to test`;
  return {
    ok: false,
    code: "too_few_cases",
    message: `The project has ${cases.length} cases in ${count} sessions. A run needs ${needs}, and a session is never in two sets.`,
  };
}

/**
 * A whole session can push a set over its limit. The oldest cases over it are in no set: in another
 * set they would be from the session that this one tests. Each set is the oldest case first.
 */
export function withinLimits<S extends SplitSets<unknown>>(sets: S): S {
  return {
    ...sets,
    validation: sets.validation.slice(-MAX_VALIDATION_CASES),
    test: sets.test.slice(-MAX_TEST_CASES),
  };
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
