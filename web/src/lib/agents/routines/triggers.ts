import { z } from "zod";
import { SEVERITIES } from "@/lib/agents/cards/domain";
import type { AgentEvent } from "@/lib/agents/events/types";

/**
 * The triggers of a `triggered` routine (spec 5.2), and the pure matcher. A trigger names a
 * source, an event type (exact, or a prefix as `alert.*`), a filter (conditions on the event's
 * fields, all true), a batching window, and an optional dedupe field. The matcher reads the
 * outbox after the routine's cursor, in order. The matching events of one trigger and one closed
 * window start one run that receives all of them; in that input, events with the same value of
 * the dedupe field count once (an event without that field is always kept). An event in a window that is still open waits: the cursor stops
 * before it. So does an event whose trigger's settle time has not passed since it reached the
 * outbox, and with it the other events of its window: a window starts one run, with all of them.
 */

export const TRIGGER_OPERATORS = ["eq", "ne", "gt", "gte", "lt", "lte", "contains", "in"] as const;
export const MAX_TRIGGERS = 5;
/** The most events one run receives; the rest are counted. */
export const MAX_RUN_EVENTS = 50;

export const conditionSchema = z.object({
  field: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("A field of the event: `severity`, `type`, `payload.errorRate`, `subjects.id`."),
  op: z.enum(TRIGGER_OPERATORS),
  value: z
    .union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))])
    .describe("For `severity`, a level: info, low, medium, high, critical."),
});

export const triggerSchema = z.object({
  source: z.string().trim().min(1).max(40).describe("`alerts`, `scorers` or `traces`."),
  type: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .describe("The event type, as `alert.fired`, or a prefix as `alert.*`."),
  filter: z.array(conditionSchema).max(10).default([]).describe("All must hold."),
  windowMinutes: z
    .union([z.literal(1), z.literal(5), z.literal(15), z.literal(60), z.literal(1440)])
    .default(5)
    .describe("The batching window: one run per window with all its matching events."),
  dedupeField: z
    .string()
    .trim()
    .max(100)
    .optional()
    .describe("Events with the same value of this field count once in a run's input."),
  settleMinutes: z
    .number()
    .int()
    .min(1)
    .max(120)
    .optional()
    .describe(
      "Wait this many minutes after an event before its run, so there is data to look at after it (a deployment).",
    ),
});

export type TriggerCondition = z.output<typeof conditionSchema>;
export type Trigger = z.output<typeof triggerSchema>;

/** One run the matcher plans: its trigger, its window, and its events. */
export type PlannedRun = {
  triggerIndex: number;
  windowStart: Date;
  events: AgentEvent[];
  /** Matching events left out of `events`: over the cap. */
  dropped: number;
};

export type TriggerPlan = { runs: PlannedRun[]; cursor: number };

/**
 * The runs that the events after the cursor start, and the new cursor. Events are read in `seq`
 * order; the first event whose window is still open for a trigger that it matches stops the
 * read, so it and the ones after it are read again on the next tick.
 */
export function planTriggeredRuns(
  triggers: readonly Trigger[],
  events: readonly AgentEvent[],
  cursor: number,
  now: Date,
): TriggerPlan {
  const groups = new Map<string, PlannedRun & { seen: Set<string> }>();
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const matches = sorted.map((event) =>
    triggers.flatMap((trigger, index) => (matchesTrigger(trigger, event) ? [index] : [])),
  );
  // When each window may start its run: once it is closed and the settle time of its newest
  // event is over. A window starts one run only, so its events wait for each other.
  const readyAt = new Map<string, number>();
  sorted.forEach((event, position) => {
    for (const index of matches[position] ?? []) {
      const size = triggers[index].windowMinutes * 60_000;
      const settle = (triggers[index].settleMinutes ?? 0) * 60_000;
      const key = `${index}:${windowOf(event, size)}`;
      const ready = Math.max(windowOf(event, size) + size, event.createdAt.getTime() + settle);
      readyAt.set(key, Math.max(readyAt.get(key) ?? 0, ready));
    }
  });
  let next = cursor;
  for (const [position, event] of sorted.entries()) {
    const matched = matches[position] ?? [];
    const open = matched.some((index) => {
      const size = triggers[index].windowMinutes * 60_000;
      return (readyAt.get(`${index}:${windowOf(event, size)}`) ?? 0) > now.getTime();
    });
    if (open) break;
    for (const index of matched) {
      const trigger = triggers[index];
      const windowStart = windowOf(event, trigger.windowMinutes * 60_000);
      const key = `${index}:${windowStart}`;
      const group = groups.get(key) ?? {
        triggerIndex: index,
        windowStart: new Date(windowStart),
        events: [],
        dropped: 0,
        seen: new Set<string>(),
      };
      groups.set(key, group);
      const dedupe = trigger.dedupeField ? dedupeValue(event, trigger.dedupeField) : null;
      if (dedupe !== null && group.seen.has(dedupe)) continue;
      if (dedupe !== null) group.seen.add(dedupe);
      if (group.events.length < MAX_RUN_EVENTS) group.events.push(event);
      else group.dropped += 1;
    }
    next = event.seq;
  }
  const runs = [...groups.values()].map(({ seen: _seen, ...run }) => run);
  return { runs, cursor: next };
}

/** The event's value of the dedupe field; null when it has none, so it is never a duplicate. */
function dedupeValue(event: AgentEvent, field: string): string | null {
  const value = valuesAt(event, field)[0];
  return value === undefined || value === null ? null : String(value);
}

/**
 * Conditions from the console's one line, as `payload.errorRate gte 0.05; severity gte high`:
 * conditions split by `;`, each `field op value`. A number stays a number, `true` and `false`
 * are booleans, and `in` takes values split by `,`.
 */
export function parseConditions(
  text: string,
): { ok: true; conditions: TriggerCondition[] } | { ok: false; error: string } {
  const conditions: TriggerCondition[] = [];
  for (const part of text
    .split(";")
    .map((piece) => piece.trim())
    .filter(Boolean)) {
    const [field, op, ...rest] = part.split(/\s+/);
    const raw = rest.join(" ");
    if (!field || !raw || !TRIGGER_OPERATORS.includes(op as TriggerCondition["op"])) {
      return {
        ok: false,
        error: `"${part}" is not a condition. Write field, operator (${TRIGGER_OPERATORS.join(", ")}), value.`,
      };
    }
    const value =
      op === "in"
        ? raw.split(",").map((item) => scalar(item.trim()) as string | number)
        : scalar(raw);
    conditions.push({ field, op: op as TriggerCondition["op"], value });
  }
  return { ok: true, conditions };
}

/** The conditions as the console's one line. */
export function formatConditions(conditions: readonly TriggerCondition[]): string {
  return conditions
    .map(
      ({ field, op, value }) => `${field} ${op} ${Array.isArray(value) ? value.join(",") : value}`,
    )
    .join("; ");
}

/** Whether an event is one the trigger waits for. */
export function matchesTrigger(trigger: Trigger, event: AgentEvent): boolean {
  if (event.source !== trigger.source) return false;
  if (!typeMatches(trigger.type, event.type)) return false;
  return trigger.filter.every((condition) => holds(condition, event));
}

/** A run's key: one run per routine, trigger and window. */
export function eventRunKey(run: Pick<PlannedRun, "triggerIndex" | "windowStart">): string {
  return `event:${run.triggerIndex}:${run.windowStart.toISOString()}`;
}

function typeMatches(pattern: string, type: string): boolean {
  if (pattern === "*") return true;
  if (pattern.endsWith(".*")) return type.startsWith(pattern.slice(0, -1));
  return pattern === type;
}

/** The window of an event, by when it reached the outbox: a late event still gets a run. */
function windowOf(event: AgentEvent, size: number): number {
  return Math.floor(event.createdAt.getTime() / size) * size;
}

function holds(condition: TriggerCondition, event: AgentEvent): boolean {
  const values = valuesAt(event, condition.field);
  if (condition.field === "severity") {
    return values.some((value) =>
      compare(severityRank(value), condition.op, severityRank(condition.value)),
    );
  }
  return values.some((value) => compare(value, condition.op, condition.value));
}

function compare(actual: unknown, op: TriggerCondition["op"], expected: unknown): boolean {
  switch (op) {
    case "eq":
      return actual === expected;
    case "ne":
      return actual !== expected;
    case "gt":
      return typeof actual === "number" && typeof expected === "number" && actual > expected;
    case "gte":
      return typeof actual === "number" && typeof expected === "number" && actual >= expected;
    case "lt":
      return typeof actual === "number" && typeof expected === "number" && actual < expected;
    case "lte":
      return typeof actual === "number" && typeof expected === "number" && actual <= expected;
    case "contains":
      return (
        typeof actual === "string" && typeof expected === "string" && actual.includes(expected)
      );
    case "in":
      return Array.isArray(expected) && (expected as unknown[]).includes(actual);
  }
}

/** The values at a dot path; an array on the way gives each element's value. */
function valuesAt(event: AgentEvent, path: string): unknown[] {
  let values: unknown[] = [event];
  for (const key of path.split(".")) {
    values = values.flatMap((value) => {
      const items = Array.isArray(value) ? value : [value];
      return items.flatMap((item) =>
        item !== null && typeof item === "object" && key in item
          ? [(item as Record<string, unknown>)[key]]
          : [],
      );
    });
  }
  return values.flatMap((value) => (Array.isArray(value) ? value : [value]));
}

function scalar(raw: string): string | number | boolean {
  if (raw === "true") return true;
  if (raw === "false") return false;
  const number = Number(raw);
  return raw !== "" && Number.isFinite(number) ? number : raw;
}

function severityRank(value: unknown): unknown {
  const rank = SEVERITIES.indexOf(value as (typeof SEVERITIES)[number]);
  return rank === -1 ? value : rank;
}
