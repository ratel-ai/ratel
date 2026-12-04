/**
 * Where a card comes from, for its origin line: the member's message that asked for it, or the
 * routine run that made it. Both are read from the card's thread, the last one before the card;
 * when both exist the later one wins, so a member's question in a routine's thread is the origin
 * of the card that answers it.
 */

/** The longest quote of a member's message on a card. */
export const ORIGIN_QUOTE_MAX = 280;

export type CardOrigin =
  | { kind: "request"; text: string; by: string | null; at: Date }
  | {
      kind: "routine";
      name: string;
      trigger: "schedule" | "manual" | "event";
      /** The event's trigger name, for an event run. */
      event: string | null;
      at: Date;
    };

export type RoutineRunRow = {
  name: string;
  trigger: string;
  runKey: string | null;
  /** The routine's triggers (`agent_routines.triggers`), as stored. */
  triggers?: unknown;
  at: Date;
};
export type RequestRow = { parts: unknown; by: string | null; at: Date };

export function pickOrigin(
  routine: RoutineRunRow | null,
  request: RequestRow | null,
): CardOrigin | null {
  const fromRequest = request ? requestOrigin(request) : null;
  const fromRoutine = routine ? routineOrigin(routine) : null;
  if (fromRequest && fromRoutine)
    return fromRequest.at >= fromRoutine.at ? fromRequest : fromRoutine;
  return fromRequest ?? fromRoutine;
}

function requestOrigin(row: RequestRow): CardOrigin | null {
  const text = textOf(row.parts);
  if (!text) return null;
  const quote =
    text.length > ORIGIN_QUOTE_MAX ? `${text.slice(0, ORIGIN_QUOTE_MAX - 1).trimEnd()}…` : text;
  return { kind: "request", text: quote, by: row.by, at: row.at };
}

function routineOrigin(row: RoutineRunRow): CardOrigin {
  const trigger = row.trigger === "event" || row.trigger === "manual" ? row.trigger : "schedule";
  const event = trigger === "event" ? eventTypeOf(row.runKey, row.triggers) : null;
  return { kind: "routine", name: row.name, trigger, event, at: row.at };
}

/**
 * The event type of an event run's trigger. The run key is `event:<trigger index>:<window>`
 * (`eventRunKey`), so the index is looked up in the routine's triggers. A trigger that is gone
 * gives no event, never the bare index.
 */
function eventTypeOf(runKey: string | null, triggers: unknown): string | null {
  const index = runKey?.startsWith("event:") ? Number(runKey.split(":")[1]) : Number.NaN;
  if (!Number.isInteger(index) || !Array.isArray(triggers)) return null;
  const type = (triggers[index] as { type?: unknown } | undefined)?.type;
  return typeof type === "string" && type.length > 0 ? type : null;
}

/** The text parts of a message, joined and on one line. */
function textOf(parts: unknown): string {
  if (!Array.isArray(parts)) return "";
  return parts
    .flatMap((part) =>
      part && typeof part === "object" && part.type === "text" && typeof part.text === "string"
        ? [part.text as string]
        : [],
    )
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}
