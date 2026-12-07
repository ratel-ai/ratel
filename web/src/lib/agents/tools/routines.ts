import { type ToolSet, tool } from "ai";
import type { z } from "zod";
import type { RoutineActionDeps } from "@/lib/agents/routines/actions";
import { writeNewRoutine } from "@/lib/agents/routines/actions";
import { routineFieldsSchema } from "@/lib/agents/routines/types";
import type { ThreadStore } from "@/lib/agents/threads/store";
import type { AgentThread } from "@/lib/agents/threads/types";
import type { AgentToolset } from "./toolset";

/**
 * The agent's tool for a routine that a member asked for in the thread (spec 6.2, D28): a
 * member's explicit command is consent, so the routine is created now, owned by the member, and
 * audited as a `command` with the member's message: the latest message of a member that this run
 * took. A run with no member's message (a routine's run) cannot use it. A routine the agent thinks of on its own is a proposal
 * instead: `propose_action` with `create_agent_routine`, which a member accepts.
 *
 * In an interactive run (`awaitApproval`, the member works with the agent on a page) every `act`
 * call waits for the member's approval in the thread, and so does this one: the call is held as
 * `create_agent_routine`, the operation an approval runs, and nothing is created before the member
 * approves it.
 */

export const CREATE_ROUTINE_TOOL_ID = "create_requested_routine";

export type RoutineToolsContext = {
  thread: AgentThread;
  threads: Pick<ThreadStore, "listMessages">;
  routines: Pick<RoutineActionDeps, "store" | "audit" | "defaultBudgetUsd" | "now">;
  /** Interactive runs: hold the call for the member's approval in the thread. */
  awaitApproval?: (call: {
    operationId: string;
    args: Record<string, unknown>;
  }) => Promise<unknown>;
};

/** The operation an approved routine request runs. */
export const CREATE_ROUTINE_OPERATION_ID = "create_agent_routine";

export type RoutineToolResult =
  | { routineId: string; summary: string; nextRunAt: string | null }
  /** An interactive run: the member's decision on the held call (`waitForApproval`). */
  | { isError: true; error: string; operationId: string; message: string }
  | { isError: true; error: "not_a_command" | "invalid_routine"; message: string };

const input = routineFieldsSchema;

/** The toolset with the routine tool beside the others. */
export function withRoutineTools(
  toolset: AgentToolset,
  context: RoutineToolsContext,
): AgentToolset {
  return {
    ...toolset,
    tools: { ...toolset.tools, ...buildRoutineTools(context) },
    riskOf: (id) => (id === CREATE_ROUTINE_TOOL_ID ? "act" : toolset.riskOf(id)),
  };
}

export function buildRoutineTools(context: RoutineToolsContext): ToolSet {
  return {
    [CREATE_ROUTINE_TOOL_ID]: tool({
      description:
        "Create a routine that the member explicitly asked for in their message, as `check every Monday that the error rate is under 2%`: periodic with a five-field cron and a time zone (ask for the time zone, or use UTC and say so), or manual. Never use it for a routine nobody asked for: propose that with propose_action and create_agent_routine.",
      inputSchema: input,
      execute: async (args) => createRequested(context, args),
    }),
  };
}

async function createRequested(
  context: RoutineToolsContext,
  args: z.input<typeof input>,
): Promise<RoutineToolResult> {
  const { thread } = context;
  const message = (await context.threads.listMessages(thread.id)).findLast(
    (candidate) =>
      candidate.author === "human" &&
      candidate.authorId !== null &&
      candidate.runJobId === thread.runJobId,
  );
  if (!message?.authorId) {
    return {
      isError: true,
      error: "not_a_command",
      message:
        "No member asked for a routine in this run. Only a member's own request creates one; propose it with propose_action and create_agent_routine instead.",
    };
  }
  // In a User Agent's thread, the routine is its user's own agent's; in a project agent's, it is
  // the team's (spec 6.2, D24), whatever scope the model wrote.
  const mine = thread.agent === "user";
  if (context.awaitApproval && !mine) {
    return context.awaitApproval({
      operationId: CREATE_ROUTINE_OPERATION_ID,
      args: { ...args, scope: "project" },
    }) as Promise<RoutineToolResult>;
  }
  const created = await writeNewRoutine(
    { ...args, scope: mine ? "user" : "project" },
    {
      ...(mine ? { agent: "user" as const } : {}),
      subject: {
        projectId: thread.projectId,
        organizationId: thread.organizationId,
        actor: message.authorId,
        name: message.authorName ?? message.authorId,
      },
      origin: "user",
      consent: "command",
      threadId: thread.id,
      messageId: message.id,
    },
    { ...context.routines, surface: "agent" },
  );
  if (!created.ok) return { isError: true, error: "invalid_routine", message: created.error };
  const { routine } = created;
  return {
    routineId: routine.id,
    summary: `Created routine: ${routine.name}`,
    nextRunAt: routine.nextRunAt?.toISOString() ?? null,
  };
}
