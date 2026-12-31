import type { Candidate } from "../domain/candidates";
import type { ContextFile } from "../domain/context";
import type { AgentFacts } from "../domain/facts";
import type { AgentWrite, StoredAgent } from "../domain/merge";

/** The code agents of a repository, as the detection reads and writes them. */
export interface CodeAgentStore {
  /** Every stored agent of the repository, missing ones too. */
  list(projectId: string, repositoryId: number): Promise<StoredAgent[]>;
  /** Writes each agent a detection found at `sha`, by folder and language. */
  save(
    at: { projectId: string; repositoryId: number; sha: string; now: Date },
    agents: readonly AgentWrite[],
  ): Promise<void>;
  /** Marks the agents a detection at `sha` did not find as `missing`. */
  markMissing(ids: readonly string[], at: { sha: string; now: Date }): Promise<void>;
}

/** What the model reads of one candidate. */
export type FactsInput = { candidate: Candidate; files: readonly ContextFile[] };

/**
 * The model that reads one candidate's files and says its facts. It gets only the files of
 * `packContext`: never a secret file.
 */
export interface FactsModel {
  readonly model: string;
  /**
   * A digest of all that decides the answer of `extract`: the model, its instructions and settings,
   * the candidate and the files. Equal digests need no second call.
   */
  fingerprint(input: FactsInput): string;
  extract(input: FactsInput & { projectId: string }): Promise<AgentFacts>;
}
