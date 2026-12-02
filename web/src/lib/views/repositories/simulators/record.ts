import type { CodeAgentTool } from "../code-agents/domain/facts";
import { argsHash } from "./domain/args";
import type { RecordingRedactor } from "./domain/redact";

/** The recordings one tool keeps, the newest. */
export const MAX_RECORDINGS_PER_TOOL = 200;
/** The tool calls one run reads for one agent key. */
const MAX_CALLS_PER_RUN = 500;
/** How far back the first run of a code agent reads. */
const FIRST_LOOKBACK_MS = 7 * 24 * 60 * 60_000;

/** One tool call of a tool span, as stored: args and result not yet redacted. */
export type ToolCall = {
  traceId: string;
  spanId: string;
  tool: string;
  args: unknown;
  result: unknown;
  seenAt: Date;
};

export type LinkedAgent = { codeAgentId: string; agentKey: string; tools: CodeAgentTool[] };

/** A redacted call, ready to write. */
export type NewRecording = {
  argsHash: string;
  args: unknown;
  result: unknown;
  traceId: string;
  spanId: string;
  seenAt: Date;
};

export type RecordDeps = {
  /** The projects with a linked code agent. */
  projects(): Promise<string[]>;
  enabled(projectId: string): Promise<boolean>;
  linkedAgents(projectId: string): Promise<LinkedAgent[]>;
  /** The newest recording of a code agent's tools, where the next run starts. */
  newestSeen(codeAgentId: string): Promise<Date | null>;
  /** The tool calls of an agent key after `since`, oldest first, at most `limit`. */
  toolCalls(projectId: string, agentKey: string, since: Date, limit: number): Promise<ToolCall[]>;
  /** Writes a simulator per tool (a new one or a refreshed schema); answers each tool's id. */
  upsertSimulators(
    projectId: string,
    codeAgentId: string,
    tools: ReadonlyArray<Pick<CodeAgentTool, "name" | "description" | "schema">>,
  ): Promise<Map<string, string>>;
  /**
   * Adds the recordings (a span once), keeps the newest `keep` and updates the count and source.
   * Answers how many it added.
   */
  saveRecordings(simulatorId: string, recordings: NewRecording[], keep: number): Promise<number>;
  redactor: RecordingRedactor;
  now: () => Date;
};

/**
 * The drain step `tool_recordings`: for each flag-on project, each code agent with a linked agent
 * key gets a simulator per tool it declares or calls, and the recent tool calls of its key become
 * redacted recordings, at most 200 per tool, the newest.
 */
export async function recordToolCalls(
  deps: RecordDeps,
): Promise<{ projects: number; recorded: number }> {
  let projects = 0;
  let recorded = 0;
  for (const projectId of await deps.projects()) {
    if (!(await deps.enabled(projectId))) continue;
    projects += 1;
    for (const agent of await deps.linkedAgents(projectId)) {
      recorded += await recordAgent(projectId, agent, deps);
    }
  }
  return { projects, recorded };
}

async function recordAgent(projectId: string, agent: LinkedAgent, deps: RecordDeps) {
  const since =
    (await deps.newestSeen(agent.codeAgentId)) ??
    new Date(deps.now().getTime() - FIRST_LOOKBACK_MS);
  const calls = await deps.toolCalls(projectId, agent.agentKey, since, MAX_CALLS_PER_RUN);
  const declared = agent.tools.filter((tool) => tool.kind === "tool");
  const names = new Set(declared.map((tool) => tool.name));
  const seen = [...new Set(calls.map((call) => call.tool))].filter((name) => !names.has(name));
  const ids = await deps.upsertSimulators(projectId, agent.codeAgentId, [
    ...declared,
    ...seen.map((name) => ({ name, description: null, schema: null })),
  ]);
  const byTool = new Map<string, NewRecording[]>();
  for (const call of calls) {
    const args = deps.redactor.json(call.args);
    const list = byTool.get(call.tool) ?? [];
    list.push({
      argsHash: argsHash(args),
      args,
      result: deps.redactor.json(call.result),
      traceId: call.traceId,
      spanId: call.spanId,
      seenAt: call.seenAt,
    });
    byTool.set(call.tool, list);
  }
  let added = 0;
  for (const [tool, recordings] of byTool) {
    const id = ids.get(tool);
    if (id) added += await deps.saveRecordings(id, recordings, MAX_RECORDINGS_PER_TOOL);
  }
  return added;
}

/** A tool payload as a span stores it: JSON text becomes its value, other text stays text. */
export function payloadValue(value: unknown): unknown {
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
