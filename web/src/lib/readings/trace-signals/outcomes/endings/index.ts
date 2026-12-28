import { abandoned } from "@/lib/readings/trace-signals/outcomes/endings/abandoned";
import { answerCut } from "@/lib/readings/trace-signals/outcomes/endings/answer-cut";
import { claimedWithoutAction } from "@/lib/readings/trace-signals/outcomes/endings/claimed-without-action";
import { couldNotDo } from "@/lib/readings/trace-signals/outcomes/endings/could-not-do";
import { emptyAnswer } from "@/lib/readings/trace-signals/outcomes/endings/empty-answer";
import { hiddenError } from "@/lib/readings/trace-signals/outcomes/endings/hidden-error";
import { loopedOut } from "@/lib/readings/trace-signals/outcomes/endings/looped-out";
import { noAnswer } from "@/lib/readings/trace-signals/outcomes/endings/no-answer";
import { timeLimitCut } from "@/lib/readings/trace-signals/outcomes/endings/time-limit-cut";
import { toolPending } from "@/lib/readings/trace-signals/outcomes/endings/tool-pending";
import {
  CANT_TELL,
  type EndingContext,
  type EndingReader,
  type EndingTurn,
  type EndingWords,
} from "@/lib/readings/trace-signals/outcomes/endings/types";
import {
  type FusionCause,
  isFusionCause,
  type TurnDoubt,
} from "@/lib/readings/trace-signals/outcomes/kinds";

export type { EndingContext, EndingReader, EndingTurn, EndingWords };

/**
 * Every silent-cause reader, in the order a turn takes its cause: when two
 * find one turn, the earlier wins. The specific causes come first, so a run
 * a time limit, a step cap or a pending tool call stopped is named for that
 * and not read as the plain `no_answer` it also is; an error hidden in an OK
 * result names what went wrong before how the run ended. Claims, a
 * refusal and an abandoned task come last: they read the words, the others the trace.
 * Adding a cause: its reader file here, its place in this list.
 */
export const ENDING_READERS: readonly EndingReader[] = [
  timeLimitCut,
  loopedOut,
  toolPending,
  hiddenError,
  noAnswer,
  answerCut,
  emptyAnswer,
  claimedWithoutAction,
  couldNotDo,
  abandoned,
];

export interface ReadEndings {
  /** Each turn's silent cause: the first reader's that found one. */
  byTurn: Map<string, FusionCause>;
  /** Turns with no cause that may have failed or answered rightly, each with why: the first reader's that said so. */
  doubts: Map<string, TurnDoubt>;
  /** Turns per cause, every reader that read counted (0 included); a reader that failed is absent. */
  turns: Partial<Record<FusionCause, number>>;
  /** The readers that threw, with their error: they are left out, and the others stand. */
  failed: Array<{ cause: FusionCause; err: unknown }>;
  /** The causes not read: the window lacks what their reader reads (`readable`), so a zero would say nothing. */
  unread: FusionCause[];
}

/** Run every reader over the window's turns in one pass, the first cause per turn winning in `readers` order. */
export async function readEndings(
  turns: readonly EndingTurn[],
  context: EndingContext,
  readers: readonly EndingReader[] = ENDING_READERS,
): Promise<ReadEndings> {
  const unread = readers
    .filter((reader) => reader.readable && !reader.readable(context))
    .map((reader) => reader.cause);
  const run = readers.filter((reader) => !unread.includes(reader.cause));
  const read = await Promise.allSettled(run.map((reader) => reader.read(turns, context)));
  const byTurn = new Map<string, FusionCause>();
  const doubts = new Map<string, TurnDoubt>();
  const turnsOf: Partial<Record<FusionCause, number>> = {};
  const failed: ReadEndings["failed"] = [];
  run.forEach(({ cause }, i) => {
    const result = read[i];
    if (result?.status !== "fulfilled") {
      failed.push({ cause, err: result?.reason });
      return;
    }
    turnsOf[cause] ??= 0;
    for (const [turnId, found] of result.value) {
      if (found === CANT_TELL || !isFusionCause(found)) {
        if (!doubts.has(turnId)) doubts.set(turnId, found === CANT_TELL ? cause : found);
      } else if (!byTurn.has(turnId)) byTurn.set(turnId, cause);
    }
  });
  for (const turnId of byTurn.keys()) doubts.delete(turnId);
  for (const cause of byTurn.values()) turnsOf[cause] = (turnsOf[cause] ?? 0) + 1;
  return { byTurn, doubts, turns: turnsOf, failed, unread };
}
