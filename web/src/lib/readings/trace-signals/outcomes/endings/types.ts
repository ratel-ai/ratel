import type { OutcomeAsk, OutcomeVerdict } from "@/lib/readings/trace-signals/outcomes/ask";
import type { FusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";
import type { RunEndings } from "@/lib/readings/trace-signals/outcomes/run-queries";
import type { EndingsRead } from "@/lib/readings/trace-signals/signals/cut-off";

/**
 * The one shape every silent-cause reader has: the window's turns in, the
 * turns it found its cause in out. A reader reads one cause and knows nothing
 * of the others; `readEndings` (`index.ts`) runs them all in one pass and
 * keeps the first cause per turn.
 */

/** One turn of the window, as a reader sees it. Ids only. */
export interface EndingTurn {
  turnId: string;
  sessionId: string;
  /** The OpenTelemetry run (trace id) the turn is, when it is one. */
  runId: string | null;
}

/** What the window holds for every reader, loaded once per reading. */
export interface EndingContext {
  projectId: string;
  /** The model calls of the window's runs, by trace id (`loadRunEndings`). */
  runs: ReadonlyMap<string, RunEndings>;
  /** How the window's runs report an ending (`endingsReadOf`); null when they cannot be read. */
  endingsRead: EndingsRead | null;
  /** What the readers that read the agent's words load, only when they run. Absent: they find nothing. */
  words?: EndingWords;
}

/**
 * The loaders of the word readers (`unanswered-question.ts`). Given only where
 * a session's turns are one person's, in order: "no next message" means
 * nothing otherwise.
 */
export interface EndingWords {
  /**
   * Of these turns, the ones that are their session's last, in a session
   * quiet for longer than the session idle time (`TURN_IDLE_CLOSE_MS`): the
   * person sent nothing after them, and is not about to.
   */
  quietLastTurns: (turnIds: readonly string[]) => Promise<ReadonlySet<string>>;
  /** The agent's final reply of each of these runs (trace ids), where content is captured. */
  replies: (runIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;
  /** The model's answers to these asks, by ask key. Absent where the model layer is off. */
  ask?: (asks: readonly OutcomeAsk[]) => Promise<ReadonlyMap<string, OutcomeVerdict>>;
}

export interface EndingReader {
  cause: FusionCause;
  /** The turns this cause was found in, each mapped to it. Throwing drops this reader alone. */
  read: (
    turns: readonly EndingTurn[],
    context: EndingContext,
  ) => Promise<ReadonlyMap<string, FusionCause>>;
}
