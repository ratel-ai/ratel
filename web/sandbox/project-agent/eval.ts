import { pathToFileURL } from "node:url";
import { recordUsage } from "@ratel-ai/sdk/serve";
import { type AiSdkAgentCall, fake, serve, withRatel } from "@ratel-ai/vercel-ai-sdk";
import { CONFIG_DEFAULTS } from "@/config-defaults";
import { AGENT_MODEL_DEFAULTS } from "@/lib/agents/config";
import { createProjectAgent, NO_MODEL_TEXT, RECALL_CONTEXT } from "@/lib/agents/runtime/agent";
import { type AgentModel, aiSdkAgentModel, type StepUsage } from "@/lib/agents/runtime/model";
import { createMemoryThreadStore } from "@/lib/agents/threads/test-support";
import { type AgentThread, messageText } from "@/lib/agents/threads/types";
import {
  cardLimits,
  NOTIFY_TOOL_ID,
  PROPOSE_TOOL_ID,
  withCardTools,
} from "@/lib/agents/tools/cards";
import { RECALL_TOOL_ID, REMEMBER_TOOL_ID, withMemoryTools } from "@/lib/agents/tools/memory";
import { NOTIFY_USER_TOOL_ID, withRequestTools } from "@/lib/agents/tools/requests";
import { CREATE_ROUTINE_TOOL_ID, withRoutineTools } from "@/lib/agents/tools/routines";
import { type AgentToolset, buildAgentToolsetWith } from "@/lib/agents/tools/toolset-builder";
import { ratelBudgetCostFor } from "@/lib/ingest/pricing";
import { NO_SESSION_ISSUE_TOOLS } from "@/lib/mcp/operations/session-issue-tools";

/**
 * The eval entry of the Project Agent (`project_agent`): the entry point of its sandbox image, and
 * the only file with fakes. Each run posts its input in a new thread of an in-memory store and
 * runs one turn of `createProjectAgent`, as the `agent_run` job does. Nothing here reaches the
 * app's database: every tool and context function is simulated (`ratel.yaml`), and the fakes
 * below answer them.
 *
 * Input: `{ "message": "..." }`, `{ "messages": [...] }` or a string; the last user message is
 * the turn (a member's message or a routine's instructions read the same). Param `model`: the strong
 * model. Without `ANTHROPIC_API_KEY` (the `ratel doctor` run check) the agent has no model and
 * answers as the app does then.
 */

const AGENT = "project_agent";
const PROJECT = "00000000-0000-4000-8000-000000000001";
const ORG = "00000000-0000-4000-8000-000000000002";
const MEMBER = "sandbox_member";
const DEFAULTS = CONFIG_DEFAULTS.agents;

/** Canned search hits: read operations that the agent finds in production. */
const SEARCH_HITS = [
  ["get_overview", "The project overview: runs, errors, cost and quality of the last days."],
  ["list_traces", "Runs (traces) with duration, status, tokens and cost; filters and paging."],
  ["get_run_summary", "One run as a conversation: the ask, the answer, each step."],
  ["get_cost_by_day", "Tokens and cost per day."],
  ["list_tasks", "The tasks of the agent, with their runs and finish rate."],
];

/** Canned results of `invoke_tool`, by operation id. */
const INVOKE_RESULTS: Record<string, unknown> = {
  get_overview: {
    ok: true,
    data: { runs7d: 1240, errorRate: 0.031, costUsd7d: 182.4, p95DurationMs: 21400 },
  },
  list_traces: {
    ok: true,
    data: {
      traces: [
        { traceId: "t-001", status: "error", durationMs: 30120, costUsd: 0.42 },
        { traceId: "t-002", status: "completed", durationMs: 12010, costUsd: 0.13 },
      ],
    },
  },
  get_run_summary: {
    ok: true,
    data: { status: "error", runError: "Tool lookup_order timed out after 30 s", steps: 4 },
  },
  get_cost_by_day: {
    ok: true,
    data: {
      days: [
        { day: "2026-12-12", costUsd: 24.1 },
        { day: "2026-12-13", costUsd: 27.9 },
      ],
    },
  },
  list_tasks: {
    ok: true,
    data: { tasks: [{ name: "Answer an order question", runs: 830, finishRate: 0.94 }] },
  },
};

export const fakes = [
  fake("search_capabilities", ({ query }: { query?: string }) => ({
    query,
    tools: {
      groups: [{ hits: SEARCH_HITS.map(([toolId, description]) => ({ toolId, description })) }],
    },
  })),
  // An id that the search did not give is unknown, as in the app's catalog.
  fake("invoke_tool", ({ toolId }: { toolId?: string }) =>
    toolId && toolId in INVOKE_RESULTS
      ? INVOKE_RESULTS[toolId]
      : {
          error: `unknown toolId: ${toolId}. Use the catalog's search tool to discover available ids.`,
          isError: true,
        },
  ),
  fake(PROPOSE_TOOL_ID, ({ title }: { title?: string }) => ({
    cardId: "card-sandbox",
    outcome: "created",
    status: "proposed",
    summary: `Proposed: ${title ?? "a change"}`,
  })),
  fake(NOTIFY_TOOL_ID, ({ title }: { title?: string }) => ({
    cardId: "card-sandbox",
    outcome: "created",
    status: "open",
    summary: `Card: ${title ?? "a finding"}`,
  })),
  fake(REMEMBER_TOOL_ID, ({ scope }: { scope?: string }) => ({
    memoryId: "memory-sandbox",
    scope: scope ?? "project",
    summary: "Saved.",
  })),
  fake(RECALL_TOOL_ID, { items: [] }),
  fake(CREATE_ROUTINE_TOOL_ID, {
    routineId: "routine-sandbox",
    summary: "The routine is saved.",
    nextRunAt: "2026-12-21T09:00:00.000Z",
  }),
  fake(NOTIFY_USER_TOOL_ID, { requestId: "request-sandbox", status: "pending" }),
  fake(RECALL_CONTEXT, []),
];

// The image runs this file; a test imports it for its fakes and its toolset, and starts nothing.
if (isEntryPoint()) {
  serve(runTurn, { fakes, agent: AGENT }).then(({ port }) =>
    console.log(`${AGENT} sandbox listens on port ${port}`),
  );
}

/** One sandbox run: the input's last user message, answered in a new thread. */
async function runTurn({ messages, params }: AiSdkAgentCall): Promise<string> {
  const { store } = createMemoryThreadStore();
  const strong = typeof params.model === "string" ? params.model : AGENT_MODEL_DEFAULTS.strong;
  const posted = await store.postMessage({
    projectId: PROJECT,
    organizationId: ORG,
    authorId: MEMBER,
    text: lastUserText(messages),
  });
  if (!posted.runJobId) throw new Error("the sandbox thread started no run");
  const price = (model: string, usage: StepUsage) =>
    ratelBudgetCostFor(model, {
      input_tokens: usage.inputTokens,
      output_tokens: usage.outputTokens,
      cached_tokens: usage.cachedTokens,
    }) ?? 0;
  const agent = createProjectAgent({
    store,
    model: agentModel(),
    toolset: sandboxToolset,
    models: { cheap: AGENT_MODEL_DEFAULTS.cheap, strong },
    budgetUsd: DEFAULTS.runBudgetUsd,
    maxSteps: DEFAULTS.runMaxSteps,
    price,
    // Each model call's tokens and cost go in the run's usage, for the cost scorers.
    track: async (model, call) => {
      const result = await call();
      recordUsage({
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        costUsd: price(model, result.usage),
      });
      return result;
    },
    traceId: () => undefined,
    // A context function: the fake answers it in each sandbox run.
    recall: async () => {
      throw new Error("The memory is not in the sandbox: simulate recall_memory_context.");
    },
  });
  await agent.runTurn({
    id: posted.runJobId,
    projectId: PROJECT,
    payload: { threadId: posted.threadId },
  });
  const answer = (await store.listMessages(posted.threadId))
    .filter((message) => message.author !== "human" && message.author !== "routine")
    .map(messageText)
    .filter(Boolean)
    .at(-1);
  return answer ?? "";
}

function isEntryPoint(): boolean {
  return process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
}

/** The model of the run: Claude with the key of the sandbox, or none, as in the app. */
function agentModel(): AgentModel {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return NO_MODEL;
  return aiSdkAgentModel({
    provider: "anthropic",
    apiKey,
    cheapModel: AGENT_MODEL_DEFAULTS.cheap,
    strongModel: AGENT_MODEL_DEFAULTS.strong,
  });
}

const NO_USAGE = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };

/** No model: one answer that says so, and no tool call. */
const NO_MODEL: AgentModel = {
  async step() {
    return {
      text: NO_MODEL_TEXT,
      toolCalls: [],
      responseMessages: [{ role: "assistant", content: NO_MODEL_TEXT }],
      finished: true,
      usage: NO_USAGE,
    };
  },
  async decide() {
    return { decision: "queue", usage: NO_USAGE };
  },
};

/**
 * The tools of a member's chat run in production (`job.ts`): the capability tools, the routine,
 * memory and request tools, and the card tools. Their stores are not in the sandbox: every tool
 * is simulated, so none of them runs. `withRatel` applies the run's mode to each tool.
 */
export async function sandboxToolset(thread: AgentThread): Promise<AgentToolset> {
  const base = await buildAgentToolsetWith(
    {
      auth: {
        kind: "project-agent",
        projectId: thread.projectId,
        organization: { id: ORG, slug: "sandbox", effectivePlan: "free" },
        threadId: thread.id,
      },
    },
    {
      operations: () => [],
      evalsEnabled: async () => false,
      sessionIssueTools: async () => NO_SESSION_ISSUE_TOOLS,
      dispatch: absent("dispatch"),
    },
  );
  const now = () => new Date();
  const withRoutines = withRoutineTools(base, {
    thread,
    threads: { listMessages: absent("thread store") },
    routines: {
      store: absentStore("routine store"),
      audit: absentStore("audit"),
      defaultBudgetUsd: DEFAULTS.runBudgetUsd,
      now,
    },
  });
  const withMemory = withMemoryTools(withRoutines, {
    thread,
    threads: { listMessages: absent("thread store") },
    store: absentStore("memory store"),
    audit: absentStore("audit"),
    now,
  });
  const withRequests = withRequestTools(
    withMemory,
    { thread, sender: absent("request sender"), deps: absentStore("request store") },
    "project",
  );
  const toolset = withCardTools(withRequests, {
    thread,
    store: absentStore("card store"),
    limits: cardLimits(DEFAULTS, { asked: false }),
  });
  return { ...toolset, tools: withRatel(toolset.tools, { agent: AGENT }) };
}

/** A dependency that the sandbox does not have: a call means a tool ran live. */
function absent(what: string): () => never {
  return () => {
    throw new Error(`The ${what} is not in the sandbox: run this tool simulated.`);
  };
}

/** A store whose every method is {@link absent}. */
function absentStore<T>(what: string): T {
  return new Proxy({}, { get: () => absent(what) }) as T;
}

/** The text of the last user message of the run's input. */
function lastUserText(messages: readonly { role: string; content: unknown }[]): string {
  const last = messages.findLast((message) => message.role === "user");
  if (!last) throw new Error("The input has no user message.");
  if (typeof last.content === "string") return last.content;
  return (last.content as { type: string; text?: string }[])
    .flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
    .join("\n");
}
