import { z } from "zod";
import { agentHref } from "@/lib/agents/paths";
import {
  changeAgentRoutine,
  createAgentRoutine,
  disableAgentRoutine,
  enableAgentRoutine,
  listAgentRoutineRuns,
  listAgentRoutines,
  type RoutineActionDeps,
  runAgentRoutine,
  SYSTEM_ROUTINE_ADMIN_ONLY,
} from "@/lib/agents/routines/actions";
import {
  routineDto,
  routineRunDto,
  routineRunsSummary,
  routinesSummary,
} from "@/lib/agents/routines/dto";
import { routineFieldsSchema, routinePatchSchema } from "@/lib/agents/routines/types";
import { routineActionDeps } from "@/lib/agents/routines/wiring";
import type { AgentAccessDeps } from "@/lib/agents/threads/actions";
import { selfTelemetryProjectId } from "@/lib/contracts/self-telemetry";
import { forbidden } from "@/lib/mcp/errors";
import { callerRole } from "@/lib/mcp/operations/monitoring/deps";
import { projectScoped } from "@/lib/mcp/operations/params";
import { agentRefusal, mcpAgentAccess } from "@/lib/mcp/operations/project-agent";
import { defineOperation, type McpOperation, type OperationContext } from "@/lib/mcp/registry";

/**
 * The agent's routines over MCP (spec 6, 9.5): list, create, change, enable, disable and run
 * them, and read a routine's run history. Each calls the same action as the Agent tab's Routines
 * section, with the surface `mcp` in the audit. The Project Agent's own toolset has them too, so
 * it proposes a routine with `propose_action` and `create_agent_routine`, and an accepted card
 * creates it with the origin `agent`.
 */

export interface AgentRoutineOperationDeps {
  routineDeps(access: AgentAccessDeps, isAdmin: RoutineActionDeps["isAdmin"]): RoutineActionDeps;
}

export const defaultAgentRoutineDeps: AgentRoutineOperationDeps = {
  routineDeps: (access, isAdmin) => routineActionDeps(access, { surface: "mcp", isAdmin }),
};

const routineIdParam = z
  .string()
  .uuid()
  .describe("The routine id, as list_agent_routines returns it.");

export function agentRoutineOperations(
  deps: AgentRoutineOperationDeps = defaultAgentRoutineDeps,
): McpOperation[] {
  // An organization admin, or the Project Agent applying a card that an admin accepted. A project
  // key is no person and never an admin (ADR-0027): any member can make one.
  const isAdmin = (ctx: OperationContext) =>
    ctx.auth.kind === "project-agent" || callerRole(ctx) === "admin";
  const actionDeps = (ctx: OperationContext) =>
    deps.routineDeps(mcpAgentAccess(ctx), async () => isAdmin(ctx));
  /** Only an admin changes or disables a system routine: also checked for a card's approver. */
  const adminForSystem = async (ctx: OperationContext, params: { routineId: string }) => {
    if (isAdmin(ctx)) return;
    const routine = await actionDeps(ctx).store.get(params.routineId);
    if (routine?.projectId === ctx.projectId && routine.origin === "system") {
      throw forbidden(SYSTEM_ROUTINE_ADMIN_ONLY);
    }
  };
  return [
    defineOperation({
      id: "list_agent_routines",
      domain: "observability",
      title: "List the agent's routines",
      description:
        "The project agent's routines and your own: what each does, its kind (periodic on a cron, triggered by events, or manual), schedule or triggers, origin (system, agent, user), whether it is on, its budget per run, and its next and last run.",
      keywords: ["routines", "scheduled checks", "agent schedule", "recurring check"],
      scope: "project",
      mutates: false,
      contentAccess: "required",
      params: z.object({ ...projectScoped }),
      async execute(ctx) {
        const listed = await listAgentRoutines({ projectId: ctx.projectId }, actionDeps(ctx));
        if (!listed.ok) throw agentRefusal(listed.error);
        return {
          data: {
            summary: routinesSummary(listed.routines),
            count: listed.routines.length,
            routines: listed.routines.map(routineDto),
            href: routinesHref(ctx.projectId),
          },
          ...(listed.routines.length === 0
            ? { hint: "No routine yet. create_agent_routine makes one." }
            : {}),
        };
      },
    }),
    defineOperation({
      id: "create_agent_routine",
      domain: "writes",
      title: "Create an agent routine",
      description:
        "Create a routine of the project agent: instructions it follows on each run; periodic on a five-field cron in a time zone (`0 9 * * 1` is Mondays at 09:00), triggered by events (an alert that fires, a scorer window, a traces window) with a filter and a batching window, or manual. Each run is a background agent run.",
      keywords: ["schedule a check", "recurring check", "every monday", "cron"],
      scope: "project",
      mutates: true,
      contentAccess: "required",
      params: z.object({ ...projectScoped, ...routineFieldsSchema.shape }),
      async execute(ctx, params) {
        const created = await createAgentRoutine(
          { ...params, projectId: ctx.projectId },
          actionDeps(ctx),
          ctx.auth.kind === "project-agent" ? "agent" : "user",
        );
        if (!created.ok) throw agentRefusal(created.error);
        return { data: routineDto(created.routine) };
      },
    }),
    defineOperation({
      id: "change_agent_routine",
      domain: "writes",
      title: "Change an agent routine",
      description:
        "Change a routine's name, description, instructions, kind, schedule, time zone, triggers, tool classes or budget per run. Only an organization admin changes a system routine.",
      keywords: ["edit routine", "reschedule"],
      scope: "project",
      mutates: true,
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        routineId: routineIdParam,
        ...routinePatchSchema.omit({ scope: true }).shape,
      }),
      authorize: adminForSystem,
      async execute(ctx, params) {
        const changed = await changeAgentRoutine(
          { ...params, projectId: ctx.projectId },
          actionDeps(ctx),
        );
        if (!changed.ok) throw agentRefusal(changed.error);
        return { data: routineDto(changed.routine) };
      },
    }),
    defineOperation({
      id: "enable_agent_routine",
      domain: "writes",
      title: "Enable an agent routine",
      description: "Turn a paused routine back on: it runs again at its next scheduled slot.",
      keywords: ["resume routine", "unpause"],
      scope: "project",
      mutates: true,
      contentAccess: "required",
      params: z.object({ ...projectScoped, routineId: routineIdParam }),
      async execute(ctx, params) {
        const set = await enableAgentRoutine(
          { projectId: ctx.projectId, routineId: params.routineId },
          actionDeps(ctx),
        );
        if (!set.ok) throw agentRefusal(set.error);
        return { data: routineDto(set.routine) };
      },
    }),
    defineOperation({
      id: "disable_agent_routine",
      domain: "writes",
      title: "Disable an agent routine",
      description:
        "Pause a routine: it keeps its run history and does not run on its schedule until enabled. Only an organization admin disables a system routine.",
      keywords: ["pause routine", "stop routine"],
      scope: "project",
      mutates: true,
      contentAccess: "required",
      params: z.object({ ...projectScoped, routineId: routineIdParam }),
      authorize: adminForSystem,
      async execute(ctx, params) {
        const set = await disableAgentRoutine(
          { projectId: ctx.projectId, routineId: params.routineId },
          actionDeps(ctx),
        );
        if (!set.ok) throw agentRefusal(set.error);
        return { data: routineDto(set.routine) };
      },
    }),
    defineOperation({
      id: "run_agent_routine",
      domain: "writes",
      title: "Run an agent routine now",
      description:
        "Start one run of a routine now, in the background, in a new thread of the project agent. Then call list_agent_routine_runs or get_agent_thread to see how it went.",
      keywords: ["run routine", "trigger routine"],
      scope: "project",
      mutates: true,
      contentAccess: "required",
      params: z.object({ ...projectScoped, routineId: routineIdParam }),
      async execute(ctx, params) {
        const ran = await runAgentRoutine(
          { projectId: ctx.projectId, routineId: params.routineId },
          actionDeps(ctx),
        );
        if (!ran.ok) throw agentRefusal(ran.error);
        return {
          data: {
            routineId: ran.routine.id,
            runId: ran.runId,
            threadId: ran.threadId,
            href: agentHref(ctx.projectId, ran.threadId),
          },
          hint: "The run works in the background. Read its thread with get_agent_thread.",
        };
      },
    }),
    defineOperation({
      id: "list_agent_routine_runs",
      domain: "observability",
      title: "A routine's run history",
      description:
        "The runs of one routine, the newest first: what started it (schedule, manual, events, with the events it received), its status, start and end, steps, cost in USD, the cards it made, its thread and its trace id.",
      keywords: ["routine runs", "routine history", "did the routine run"],
      scope: "project",
      mutates: false,
      contentAccess: "required",
      params: z.object({
        ...projectScoped,
        routineId: routineIdParam,
        limit: z.number().int().min(1).max(50).default(20),
      }),
      async execute(ctx, params) {
        const read = await listAgentRoutineRuns(
          { projectId: ctx.projectId, routineId: params.routineId, limit: params.limit },
          actionDeps(ctx),
        );
        if (!read.ok) throw agentRefusal(read.error);
        return {
          data: {
            summary: routineRunsSummary(read.routine, read.runs),
            routine: routineDto(read.routine),
            count: read.runs.length,
            runs: read.runs.map((run) =>
              routineRunDto(ctx.projectId, run, selfTelemetryProjectId()),
            ),
          },
          ...(read.runs.length === 0 ? { hint: "No run yet. run_agent_routine starts one." } : {}),
        };
      },
    }),
  ];
}

function routinesHref(projectId: string): string {
  return `${agentHref(projectId)}/routines`;
}
