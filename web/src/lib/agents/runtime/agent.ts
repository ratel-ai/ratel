import { tool } from "@ratel-ai/sdk/serve";
import { type RunDeps, type RunJob, type RunSummary, runAgentTurn } from "./run";

/**
 * The Project Agent, built only from what it is given (`RunDeps`): the thread store, the model,
 * the toolset and the context functions. It reads no setting and opens no connection: the
 * `agent_run` job (`job.ts`) gives it the app's dependencies, and the sandbox eval entry
 * (`web/sandbox/project-agent`) gives it its own.
 *
 * The context functions that the code calls on its own (the memory recall, a routine's triage)
 * go through the Ratel SDK's function wrapper. Outside a sandbox run they run as before. In a
 * sandbox run they follow the run's mode, like a tool: `simulated` answers from the eval entry's
 * fake, and nothing reads the database.
 */

/** What a run answers when this deployment has no model for the agents. */
export const NO_MODEL_TEXT =
  "The agent has no model. Set ANTHROPIC_API_KEY, or ANTHROPIC_BACKEND=bedrock, and send the message again.";

/** The name of the memory recall, a context function of the run. */
export const RECALL_CONTEXT = "recall_memory_context";
/** The name of a routine's triage, a context function of the run. */
export const TRIAGE_CONTEXT = "routine_triage";

export type ProjectAgentDeps = RunDeps;

export type ProjectAgent = {
  /** Answer the new messages of the job's thread (one `agent_run` job). */
  runTurn(job: RunJob): Promise<RunSummary>;
};

export function createProjectAgent(deps: ProjectAgentDeps): ProjectAgent {
  const { recall, triage } = deps;
  const wrapped: RunDeps = {
    ...deps,
    ...(recall ? { recall: tool(RECALL_CONTEXT, { execute: recall }) } : {}),
    ...(triage ? { triage: tool(TRIAGE_CONTEXT, { execute: triage }) } : {}),
  };
  return { runTurn: (job) => runAgentTurn(job, wrapped) };
}
