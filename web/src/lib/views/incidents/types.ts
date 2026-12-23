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

/** Where an investigation is (`alertInvestigation`): see `alert_incident_investigations`. */
export const INVESTIGATION_STATUSES = ["pending", "running", "done", "failed", "skipped"] as const;
export type InvestigationStatus = (typeof INVESTIGATION_STATUSES)[number];

/**
 * Why an investigation was skipped: the triage saw no need (`triage_no_action`, its reason is the
 * summary), the project's event triage routine is off or missing (`agent_off`), or no run took the
 * fire in time (`not_started`).
 */
export const INVESTIGATION_SKIP_REASONS = ["triage_no_action", "agent_off", "not_started"] as const;
export type InvestigationSkipReason = (typeof INVESTIGATION_SKIP_REASONS)[number];

/** A card the investigation's run opened or updated: a proposal or a notification. */
export interface InvestigationCard {
  id: string;
  kind: "proposal" | "notification";
  title: string;
}

/** What the project agent found about an incident. Safe for the browser. */
export interface IncidentInvestigation {
  incidentId: string;
  status: InvestigationStatus;
  skipReason: InvestigationSkipReason | null;
  /** The finding, in Markdown; null until the run ends. */
  summary: string | null;
  error: string | null;
  routineRunId: string | null;
  threadId: string | null;
  cards: InvestigationCard[];
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}
