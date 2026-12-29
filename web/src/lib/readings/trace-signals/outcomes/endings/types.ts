import type { OutcomeAsk, OutcomeVerdict } from "@/lib/readings/trace-signals/outcomes/ask";
import type { FusionCause, TurnDoubt } from "@/lib/readings/trace-signals/outcomes/kinds";
import type { RunEndings } from "@/lib/readings/trace-signals/outcomes/run-queries";
import type { EndingsRead } from "@/lib/readings/trace-signals/signals/cut-off";
import type { RunToolCall } from "@/lib/readings/trace-signals/signals/hidden-error";
import type { LoopEnd } from "@/lib/readings/trace-signals/signals/loops";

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
  /** The streak its tool calls ended inside (`endedInLoop`), read from its ledger steps; null or absent when none. */
  loop?: LoopEnd | null;
  /** The tool ids of the turn's calls that worked, in order. Absent: not known. */
  okTools?: readonly string[];
}

/** What the window holds for every reader, loaded once per reading. */
export interface EndingContext {
  projectId: string;
  /** The model calls of the window's runs, by trace id (`loadRunEndings`). */
  runs: ReadonlyMap<string, RunEndings>;
  /** How the window's runs report an ending (`endingsReadOf`); null when they cannot be read. */
  endingsRead: EndingsRead | null;
  /**
   * The tool calls of the window's runs, by trace id, each run's in order
   * (`loadRunToolCalls`): loaded on the first ask, once for every reader.
   * Absent: tool calls cannot be read, and the readers of them read nothing.
   */
  toolCalls?: () => Promise<ReadonlyMap<string, readonly RunToolCall[]>>;
  /**
   * The agent's reply in each turn, by turn id, where content is captured and
   * sessions are one person's. PRIVACY: held in memory for the reading only;
   * a reader keeps a cause, never words. Absent: replies cannot be read.
   */
  replies?: ReadonlyMap<string, string>;
  /**
   * The person's message that started each of these turns, by turn id, where
   * it was captured. PRIVACY: read in memory and dropped. Absent: not known.
   */
  asks?: (turnIds: readonly string[]) => Promise<ReadonlyMap<string, string>>;
  /**
   * The tools each of these turns asked for last and got no result from, by
   * turn id: tool names only. Absent: not captured.
   */
  pendingTools?: (turnIds: readonly string[]) => Promise<ReadonlyMap<string, readonly string[]>>;
  /** What the readers that read the agent's words load, only when they run. Absent: they find nothing. */
  words?: EndingWords;
}

/**
 * The loaders of the word readers (`abandoned.ts`). Given only where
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

/**
 * What a reader says of a turn that may have failed on its cause or may have
 * answered rightly: the cause is the turn's doubt (`TurnDoubt`), and the turn
 * does not fail. A task that ends on it is `unknown`, unless something else
 * decides it.
 */
export const CANT_TELL = "cant_tell";

/** What a reader finds in a turn: its cause, its cause in doubt, or a doubt of another name. */
export type EndingFound = FusionCause | typeof CANT_TELL | Exclude<TurnDoubt, FusionCause>;

export interface EndingReader {
  cause: FusionCause;
  /** Whether the window holds what this reader reads; when it does not, the reader is not run and is listed as unread. Absent: always. */
  readable?: (context: EndingContext) => boolean;
  /** The turns this cause was found in, each mapped to it, or to a doubt. Throwing drops this reader alone. */
  read: (
    turns: readonly EndingTurn[],
    context: EndingContext,
  ) => Promise<ReadonlyMap<string, EndingFound>>;
}
