export type { DailySpend } from "../budget/daily-spend";

import type { Recording } from "./domain/args";

/** `recorded`: it has recorded calls; `code`: the builder wrote it in code; `generated`: the model only. */
export type SimulatorSource = "recorded" | "code" | "generated";

export type ToolSimulator = {
  id: string;
  projectId: string;
  codeAgentId: string;
  toolName: string;
  schema: unknown;
  description: string | null;
  notes: string | null;
  source: SimulatorSource;
};

/** The read side of the simulators, for the simulate route. */
export type SimulatorStore = {
  /** The simulator of a tool in a project; the most recently updated when two code agents have it. */
  find(projectId: string, toolName: string): Promise<ToolSimulator | null>;
  /** The newest recording with these args. */
  exactRecording(simulatorId: string, argsHash: string): Promise<Recording | null>;
  /** The newest recordings, at most `limit`. */
  recentRecordings(simulatorId: string, limit: number): Promise<Recording[]>;
};
