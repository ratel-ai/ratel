import type { FailedRun } from "./domain/active";

/**
 * What the prompt edits read and call outside the database (RTL-2303). The adapters are in
 * `adapters/`; the tests pass fakes.
 */

/** The failed runs of a project in a window, newest first. */
export interface FailedRunsReader {
  failedRuns(projectId: string, since: Date, limit: number): Promise<FailedRun[]>;
}

/** The model that drafts the edit (through the model kit, `model.ts`). */
export interface PromptDraftModel {
  model: string;
  complete(input: {
    system: string;
    user: string;
    maxTokens: number;
  }): Promise<{ text: string; usage: { inputTokens: number; outputTokens: number } }>;
}
