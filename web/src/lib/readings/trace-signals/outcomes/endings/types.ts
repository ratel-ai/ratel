import type { FusionCause } from "@/lib/readings/trace-signals/outcomes/kinds";
import type { RunEndings } from "@/lib/readings/trace-signals/outcomes/run-queries";
import type { EndingsRead } from "@/lib/readings/trace-signals/signals/cut-off";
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
}

/** What the window holds for every reader, loaded once per reading. */
export interface EndingContext {
  projectId: string;
  /** The model calls of the window's runs, by trace id (`loadRunEndings`). */
  runs: ReadonlyMap<string, RunEndings>;
  /** How the window's runs report an ending (`endingsReadOf`); null when they cannot be read. */
  endingsRead: EndingsRead | null;
}

export interface EndingReader {
  cause: FusionCause;
  /** The turns this cause was found in, each mapped to it. Throwing drops this reader alone. */
  read: (
    turns: readonly EndingTurn[],
    context: EndingContext,
  ) => Promise<ReadonlyMap<string, FusionCause>>;
}
