/**
 * The score of a rule over labelled cases: what it caught of what it should
 * catch, and what it caught that it should not. Pure.
 *
 * A rule that fails a task is held to `FAIL_BAR`: of the tasks it fails, at
 * least 19 in every 20 must really have failed. A rule under the bar may say
 * "can't tell", never "failed".
 */

/** The least share of a rule's hits that must be right before it can fail a task. */
export const FAIL_BAR = 0.95;

export interface RuleScore {
  cases: number;
  /** Cases the rule should hit. */
  positives: number;
  /** Of those, the ones it hit. */
  caught: number;
  /** Cases it hit and should not: good tasks wrongly failed, or two tasks wrongly joined. */
  wronglyHit: number;
  /** The share of its hits that are right; null when it hit nothing. */
  precision: number | null;
  /** The ids behind the counts, for the handoff. */
  missed: string[];
  wrong: string[];
}

export function scoreRule<Case extends { id: string }>(
  cases: readonly Case[],
  should: (one: Case) => boolean,
  hits: (one: Case) => boolean,
): RuleScore {
  const missed: string[] = [];
  const wrong: string[] = [];
  let caught = 0;
  for (const one of cases) {
    const expected = should(one);
    const hit = hits(one);
    if (expected && hit) caught += 1;
    else if (expected) missed.push(one.id);
    else if (hit) wrong.push(one.id);
  }
  const all = caught + wrong.length;
  return {
    cases: cases.length,
    positives: caught + missed.length,
    caught,
    wronglyHit: wrong.length,
    precision: all > 0 ? caught / all : null,
    missed,
    wrong,
  };
}

/** Whether a rule may fail a task: it hit something, and enough of its hits are right. */
export const mayFail = (score: RuleScore): boolean =>
  score.precision !== null && score.precision >= FAIL_BAR;

/** One line for a handoff or a test's message. */
export const scoreLine = (name: string, score: RuleScore): string =>
  `${name}: caught ${score.caught} of ${score.positives}, wrongly hit ${score.wronglyHit} of ${score.cases - score.positives}`;
