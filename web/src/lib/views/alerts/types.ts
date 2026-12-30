import type { SqlQuery } from "@/lib/contracts/query";

/**
 * What a rule compares: RQL text that gives one row with one number, with the metric form's
 * selection (ungrouped) when the form wrote it. A rule stored as an ungrouped metric is read as
 * one (`parseAlertQuery`).
 */
export type AlertQuery = SqlQuery;

export const ALERT_OPERATORS = ["above", "below"] as const;
export type AlertOperator = (typeof ALERT_OPERATORS)[number];

export const ALERT_WINDOWS = [5, 15, 60, 1440] as const;
/** In minutes. */
export type AlertWindow = (typeof ALERT_WINDOWS)[number];

export const ALERT_STATES = ["ok", "alerting", "no_data"] as const;
export type AlertState = (typeof ALERT_STATES)[number];

export interface AlertCondition {
  operator: AlertOperator;
  threshold: number;
  windowMinutes: AlertWindow;
}

/** A rule as a person edits it. */
export interface AlertDraft extends AlertCondition {
  name: string;
  /** The query object of a widget, without dimensions: an alert compares one number. */
  query: AlertQuery;
  /** Where its messages go. Empty: it notifies nobody. */
  destinationIds: string[];
  /** The dashboards pinned on it, which its incidents show. Absent: none. */
  dashboardIds?: string[];
}

export interface AlertRule extends Omit<AlertDraft, "query" | "dashboardIds"> {
  id: string;
  dashboardIds: string[];
  /** Null: what is stored is no query any more, and the rule needs attention. */
  query: AlertQuery | null;
  /** Why it needs attention. */
  problem: string | null;
  /** Why its last evaluation failed (an RQL rule whose query RQL refused), or null. It does not fire. */
  lastError: string | null;
  projectId: string;
  enabled: boolean;
  state: AlertState;
  /** The last message said "firing": the next one can only be a recovery. */
  firing: boolean;
  lastValue: number | null;
  stateChangedAt: Date | null;
}

/** A rule that alerts now, as the Overview shows it. */
export type AlertingRule = Pick<
  AlertRule,
  "id" | "name" | "operator" | "threshold" | "lastValue" | "stateChangedAt"
> & { query: AlertQuery };

/** How many rules a project has, how many are on, and how many of those have no data. */
/** A rule added lately that does not alert now: the Overview keeps it in view. */
export interface AddedAlertRule {
  id: string;
  name: string;
  state: Exclude<AlertState, "alerting">;
  createdAt: Date;
}

export interface AlertRuleCounts {
  total: number;
  on: number;
  noData: number;
}

export type AlertDestinationKind = "webhook" | "slack_channel";

/** Where messages go, as the pages show it: no secret is ever read back. */
export type AlertDestination = { id: string; name: string } & (
  | {
      kind: "webhook";
      /** The end of the URL. */
      lastFour: string;
    }
  | {
      kind: "slack_channel";
      teamId: string;
      channelId: string;
      /** Slack's code of why the app could not post there the last time. */
      accessError: string | null;
    }
);

/** What a state change tells people. A change to or from "no data" may tell nothing. */
export type AlertNoticeKind = "fire" | "recovery";

export const MAX_ALERT_RULES = 100;
export const MAX_ALERT_NAME = 80;
export const MAX_DESTINATION_NAME = 80;
/** Dashboards one rule may pin. */
export const MAX_PINNED_DASHBOARDS = 10;
