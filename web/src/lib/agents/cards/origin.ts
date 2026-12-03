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

export type RoutineRunRow = { name: string; trigger: string; runKey: string | null; at: Date };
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
  // An event run's key is `event:<trigger>:<window>`.
  const event =
    trigger === "event" && row.runKey?.startsWith("event:")
      ? (row.runKey.split(":")[1] ?? null)
      : null;
  return { kind: "routine", name: row.name, trigger, event: event || null, at: row.at };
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
