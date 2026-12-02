import { agentHref } from "@/lib/agents/paths";
import { traceHref } from "@/lib/views/scorers/paths";
import type { Routine, RoutineRun } from "./types";

/** Routines and runs as the browser and an MCP client get them: dates as ISO strings. */

export type RoutineDto = ReturnType<typeof routineDto>;
export type RoutineRunDto = ReturnType<typeof routineRunDto>;

export function routineDto(routine: Routine) {
  return {
    id: routine.id,
    name: routine.name,
    description: routine.description,
    instructions: routine.instructions,
    kind: routine.kind,
    schedule: routine.schedule,
    timeZone: routine.timeZone,
    triggers: routine.triggers,
    scope: routine.scope,
    toolClasses: routine.toolClasses,
    outputChannels: routine.outputChannels,
    origin: routine.origin,
    systemKey: routine.systemKey,
    ownerName: routine.ownerName,
    enabled: routine.enabled,
    /** `on` or `paused`, as the Routines section and the MCP view say it. */
    state: routine.enabled ? ("on" as const) : ("paused" as const),
    budgetUsd: routine.budgetUsd,
    nextRunAt: routine.nextRunAt?.toISOString() ?? null,
    lastRunAt: routine.lastRunAt?.toISOString() ?? null,
    createdAt: routine.createdAt.toISOString(),
    updatedAt: routine.updatedAt.toISOString(),
  };
}

/**
 * One run for the browser and MCP. `traceProjectId`: Ratel's own project, where the run's
 * `invoke_agent` trace goes (`RATEL_SELF_TELEMETRY_PROJECT_ID`); unset, the run has no trace link.
 */
export function routineRunDto(
  projectId: string,
  run: RoutineRun,
  traceProjectId: string | undefined,
) {
  return {
    id: run.id,
    trigger: run.trigger,
    slot: run.slot?.toISOString() ?? null,
    eventCount: run.events.length,
    events: run.events.map((event) => ({
      type: event.type,
      occurredAt: event.occurredAt,
      severity: event.severity,
      subjects: event.subjects.map((subject) => subject.name ?? subject.id),
    })),
    status: run.status,
    steps: run.steps,
    modelCalls: run.modelCalls,
    costUsd: Math.round(run.costUsd * 10_000) / 10_000,
    cards: run.cards,
    error: run.error,
    threadId: run.threadId,
    threadHref: run.threadId ? agentHref(projectId, run.threadId) : null,
    traceId: run.traceId,
    traceHref: run.traceId && traceProjectId ? traceHref(traceProjectId, run.traceId) : null,
    createdAt: run.createdAt.toISOString(),
    startedAt: run.startedAt?.toISOString() ?? null,
    endedAt: run.endedAt?.toISOString() ?? null,
  };
}

/** The routines in one line, for an MCP host that shows text: name, kind, schedule, on or paused. */
export function routinesSummary(routines: readonly Routine[]): string {
  if (routines.length === 0) return "No routine yet.";
  const items = routines.map((routine) => {
    const kind = routine.kind === "periodic" ? `periodic ${routine.schedule}` : routine.kind;
    return `${routine.name} (${kind}, ${routine.enabled ? "on" : "paused"})`;
  });
  return `${routines.length} routine${routines.length === 1 ? "" : "s"}: ${items.join("; ")}.`;
}

/** A routine's runs in one line: how many, and how the last one went. */
export function routineRunsSummary(routine: Routine, runs: readonly RoutineRun[]): string {
  const [last] = runs;
  if (!last) return `${routine.name}: no run yet.`;
  const cards = `made ${last.cards} card${last.cards === 1 ? "" : "s"}`;
  return `${routine.name}: ${runs.length} run${runs.length === 1 ? "" : "s"}. The last one ${last.status} (${last.trigger}), cost $${(Math.round(last.costUsd * 10_000) / 10_000).toString()}, ${cards}.`;
}
