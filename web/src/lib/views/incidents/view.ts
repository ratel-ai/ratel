import type { Bucket } from "@/lib/contracts/query";
import type { AlertState } from "@/lib/views/alerts/types";
import type { AlertIncident } from "@/lib/views/incidents/types";

/** What an incident's page draws: its timeline and the range of its chart. Pure and safe for the browser. */

/**
 * One moment of an incident: it fired, its value peaked, its data stopped or came back, it
 * recovered, or its rule was deleted.
 */
export interface IncidentMoment {
  kind: "fire" | "peak" | "no_data" | "data" | "recovery" | "rule_deleted";
  at: Date;
  /** The value read then; null without one (no data, a deletion, a pruned recovery). */
  value: number | null;
}

/** A state change of the rule, as `alert_events` keeps it. */
export interface IncidentEvent {
  at: Date;
  fromState: AlertState;
  toState: AlertState;
  value: number | null;
  notice: "fire" | "recovery" | null;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** The longest incident drawn by the hour: longer ones would have too many points. */
const MAX_HOURLY_MS = 5 * DAY_MS;

/**
 * The moments of an incident, oldest first. The fire and the peak are the incident's own, so they
 * stay after the history is pruned; the state changes between them are the rule's history
 * (`events`), from the fire to the resolution. A resolution without its event is still a moment.
 */
export function incidentTimeline(
  incident: Pick<
    AlertIncident,
    "openedAt" | "resolvedAt" | "resolution" | "fireValue" | "peakValue" | "peakAt"
  >,
  events: readonly IncidentEvent[],
): IncidentMoment[] {
  const { openedAt, resolvedAt } = incident;
  const moments: IncidentMoment[] = [{ kind: "fire", at: openedAt, value: incident.fireValue }];
  if (incident.peakAt > openedAt)
    moments.push({ kind: "peak", at: incident.peakAt, value: incident.peakValue });
  const during = events.filter(
    ({ at }) => at > openedAt && (resolvedAt === null || at <= resolvedAt),
  );
  for (const event of during) {
    const kind = momentOf(event);
    if (kind) moments.push({ kind, at: event.at, value: kind === "no_data" ? null : event.value });
  }
  if (resolvedAt && !moments.some(({ kind }) => kind === "recovery"))
    moments.push({
      kind: incident.resolution === "rule_deleted" ? "rule_deleted" : "recovery",
      at: resolvedAt,
      value: null,
    });
  // Stable: at the same time, the fire stays first.
  return moments.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/**
 * The range of an incident's chart: the day before it, the incident and 6 hours after it, by the
 * hour; by the day the week before it to a day after it, when the measure has no hours or the
 * incident lasts more than 5 days. Never after now.
 */
export function incidentChartRange(
  { openedAt, resolvedAt }: Pick<AlertIncident, "openedAt" | "resolvedAt">,
  finest: Bucket,
  now: Date,
): { since: Date; until: Date; bucket: Bucket } {
  const end = resolvedAt ?? now;
  const hourly = finest === "hour" && end.getTime() - openedAt.getTime() <= MAX_HOURLY_MS;
  const [before, after, unit] = hourly
    ? [DAY_MS, 6 * HOUR_MS, HOUR_MS]
    : [7 * DAY_MS, DAY_MS, DAY_MS];
  const start = openedAt.getTime() - before;
  return {
    since: new Date(start - (start % unit)),
    until: new Date(Math.min(now.getTime(), end.getTime() + after)),
    bucket: hourly ? "hour" : "day",
  };
}

/** How long an incident lasted, in the two largest units: "2 h 14 min", "3 d 4 h". */
export function incidentDurationText(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "under a minute";
  const [days, hours] = [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60)];
  const parts =
    days > 0
      ? [`${days} d`, hours > 0 ? `${hours} h` : ""]
      : hours > 0
        ? [`${hours} h`, minutes % 60 > 0 ? `${minutes % 60} min` : ""]
        : [`${minutes} min`];
  return parts.filter(Boolean).join(" ");
}

/** The moment a state change is, or null: the fire and the recovery's own rows are read apart. */
function momentOf({ notice, fromState, toState }: IncidentEvent): IncidentMoment["kind"] | null {
  if (notice === "recovery") return "recovery";
  if (notice === "fire") return null;
  if (toState === "no_data") return "no_data";
  return fromState === "no_data" && toState === "alerting" ? "data" : null;
}
