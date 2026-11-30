import { agentHref } from "@/lib/agents/paths";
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
    budgetUsd: routine.budgetUsd,
    nextRunAt: routine.nextRunAt?.toISOString() ?? null,
    lastRunAt: routine.lastRunAt?.toISOString() ?? null,
    createdAt: routine.createdAt.toISOString(),
    updatedAt: routine.updatedAt.toISOString(),
  };
}

export function routineRunDto(projectId: string, run: RoutineRun) {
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
    createdAt: run.createdAt.toISOString(),
    startedAt: run.startedAt?.toISOString() ?? null,
    endedAt: run.endedAt?.toISOString() ?? null,
  };
}
