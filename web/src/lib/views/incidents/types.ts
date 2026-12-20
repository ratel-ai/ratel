import type { AlertOperator, AlertQuery, AlertWindow } from "@/lib/views/alerts/types";

/** Why an incident is resolved: its rule recovered, or its rule was deleted. */
export const INCIDENT_RESOLUTIONS = ["recovered", "rule_deleted"] as const;
export type IncidentResolution = (typeof INCIDENT_RESOLUTIONS)[number];

/**
 * One fire of an alert rule, from its fire to its recovery. It keeps the rule's condition of the
 * fire: a later change of the rule does not change what fired. Safe for the browser.
 */
export interface AlertIncident {
  id: string;
  projectId: string;
  /** Null: the rule was deleted. */
  ruleId: string | null;
  /** The rule's name at the fire. */
  ruleName: string;
  /** The rule's query at the fire, or null when what was stored is no query. */
  query: AlertQuery | null;
  operator: AlertOperator;
  threshold: number;
  windowMinutes: AlertWindow;
  openedAt: Date;
  /** Null: open. */
  resolvedAt: Date | null;
  resolution: IncidentResolution | null;
  /** The value that fired. */
  fireValue: number;
  /** The worst value while open: the highest for "above", the lowest for "below". */
  peakValue: number;
  peakAt: Date;
  /** The `alert_events` rows of the fire and of the recovery. Null once the history is pruned. */
  fireEventId: string | null;
  recoveryEventId: string | null;
}

/** A dashboard related to an incident: pinned on its rule, or with a widget on its measure. */
export interface RelatedDashboard {
  id: string;
  name: string;
  /** "pinned": the rule names it. "measure": a widget shows the rule's measure with its filters. */
  reason: "pinned" | "measure";
  /** The widgets on the rule's measure; empty for a pinned dashboard without one. */
  widgetIds: string[];
}

/** An incident as a list shows it: the open ones first, then the newest. */
export const MAX_INCIDENTS_LISTED = 100;
/** How long a resolved incident is kept, as the alert history (the owner's choice). */
export const INCIDENT_HISTORY_DAYS = 90;
