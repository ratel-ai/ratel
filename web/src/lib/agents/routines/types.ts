import { z } from "zod";
import { MAX_TRIGGERS, type Trigger, triggerSchema } from "./triggers";

/**
 * Routines and their runs as the code sees them (spec 6.1 and 6.5), and the one schema of a
 * routine's fields that the console, the MCP operations and the agent's tools share.
 */

export const ROUTINE_KINDS = ["periodic", "triggered", "manual"] as const;
export const ROUTINE_ORIGINS = ["system", "agent", "user"] as const;
export const ROUTINE_SCOPES = ["project", "user"] as const;
/** `act` is not a class a routine can have: every `act` needs a person's consent (D28). */
export const ROUTINE_TOOL_CLASSES = ["read", "propose"] as const;
export const ROUTINE_OUTPUT_CHANNELS = ["needs_you"] as const;
export const ROUTINE_TRIGGERS = ["schedule", "manual", "event"] as const;

export type RoutineKind = (typeof ROUTINE_KINDS)[number];
export type RoutineOrigin = (typeof ROUTINE_ORIGINS)[number];
export type RoutineScope = (typeof ROUTINE_SCOPES)[number];
export type RoutineToolClass = (typeof ROUTINE_TOOL_CLASSES)[number];
export type RoutineOutputChannel = (typeof ROUTINE_OUTPUT_CHANNELS)[number];
export type RoutineRunTrigger = (typeof ROUTINE_TRIGGERS)[number];

/** The most a routine's run may spend, in USD. */
export const MAX_ROUTINE_BUDGET_USD = 5;
export const MAX_INSTRUCTIONS_LENGTH = 8_000;

/** Each field of a routine, without defaults: a change names only what it changes. */
const fieldShape = {
  name: z.string().trim().min(1).max(120).describe("A short name, as `Error rate check`."),
  description: z.string().trim().max(500).describe("What it is for, in one line."),
  instructions: z
    .string()
    .trim()
    .min(1)
    .max(MAX_INSTRUCTIONS_LENGTH)
    .describe("What the agent does on each run, in plain words."),
  kind: z
    .enum(ROUTINE_KINDS)
    .describe(
      "`periodic` runs on its schedule; `triggered` on its triggers' events; `manual` only when someone runs it.",
    ),
  schedule: z
    .string()
    .trim()
    .nullable()
    .describe("For `periodic`: a five-field cron, as `0 9 * * 1` for Mondays at 09:00."),
  timeZone: z.string().trim().min(1).describe("The schedule's IANA time zone, as `Europe/Rome`."),
  triggers: z
    .array(triggerSchema)
    .max(MAX_TRIGGERS)
    .describe("For `triggered`: the events that start a run, as an alert that fires."),
  scope: z.enum(ROUTINE_SCOPES).describe("`project`: the team's routine. `user`: yours only."),
  toolClasses: z
    .array(z.enum(ROUTINE_TOOL_CLASSES))
    .min(1)
    .describe("`read` reads the project; `propose` makes cards."),
  outputChannels: z
    .array(z.enum(ROUTINE_OUTPUT_CHANNELS))
    .min(1)
    .describe("Where the output goes: `needs_you`."),
  budgetUsd: z
    .number()
    .positive()
    .max(MAX_ROUTINE_BUDGET_USD)
    .describe("What one run may spend on model calls, in USD."),
};

/** The fields a member, a coding agent or the agent writes for a new routine. */
export const routineFieldsSchema = z.object({
  ...fieldShape,
  description: fieldShape.description.default(""),
  schedule: fieldShape.schedule.default(null),
  timeZone: fieldShape.timeZone.default("UTC"),
  triggers: fieldShape.triggers.default([]),
  scope: fieldShape.scope.default("project"),
  toolClasses: fieldShape.toolClasses.default(["read", "propose"]),
  outputChannels: fieldShape.outputChannels.default(["needs_you"]),
  budgetUsd: fieldShape.budgetUsd.optional(),
});

export type RoutineFields = z.output<typeof routineFieldsSchema>;

/** A change: any of the fields, none filled in. */
export const routinePatchSchema = z.object(fieldShape).partial();

export type RoutinePatch = z.output<typeof routinePatchSchema>;

export type Routine = {
  id: string;
  /** For a User Agent's routine: its home project, where the run queues. */
  projectId: string;
  organizationId: string;
  scope: RoutineScope;
  /** Who runs it: the Project Agent, or the User Agent of `userId` (always scope `user`). */
  agent: "project" | "user";
  userId: string | null;
  name: string;
  description: string;
  instructions: string;
  kind: RoutineKind;
  schedule: string | null;
  timeZone: string;
  triggers: Trigger[];
  /** The last outbox event the triggers read. */
  eventCursor: number;
  toolClasses: RoutineToolClass[];
  outputChannels: RoutineOutputChannel[];
  origin: RoutineOrigin;
  /** A system routine's key (`system/definitions.ts`); null for any other. */
  systemKey: string | null;
  ownerId: string | null;
  ownerName: string | null;
  enabled: boolean;
  budgetUsd: number;
  nextRunAt: Date | null;
  lastRunAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

/** An outbox event as a run receives it. */
export type RunEvent = {
  id: string;
  seq: number;
  source: string;
  type: string;
  occurredAt: string;
  severity: string;
  subjects: { kind: string; id: string; name?: string }[];
  payload: Record<string, unknown>;
};

export type RoutineRunStatus = "queued" | "running" | "succeeded" | "failed" | "stopped";

/** One run, with how it went: read from its job, its usage records and its thread. */
export type RoutineRun = {
  id: string;
  routineId: string;
  trigger: RoutineRunTrigger;
  slot: Date | null;
  requestedBy: string | null;
  /** The events an event run received. */
  events: RunEvent[];
  jobId: string;
  threadId: string | null;
  status: RoutineRunStatus;
  steps: number;
  modelCalls: number;
  error: string | null;
  costUsd: number;
  cards: number;
  traceId: string | null;
  createdAt: Date;
  startedAt: Date | null;
  endedAt: Date | null;
};

/** A run's status from its job's status and the run summary the job returned. */
export function runStatus(jobStatus: string, result: unknown): RoutineRunStatus {
  if (jobStatus === "queued") return "queued";
  if (jobStatus === "running") return "running";
  if (jobStatus === "error") return "failed";
  const status = (result as { status?: string } | null)?.status;
  if (status === "failed") return "failed";
  if (status === "stopped" || status === "skipped") return "stopped";
  return "succeeded";
}
