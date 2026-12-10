import { MISSING } from "@/lib/synthesis/traces/v2/format";
import { measuredText, unitOf } from "@/lib/views/alerts/format";
import { alertHref, alertsHref, newAlertHref } from "@/lib/views/alerts/links";
import type { AddedAlertRule, AlertingRule, AlertRuleCounts } from "@/lib/views/alerts/types";
import { relativeTimeLabel } from "@/lib/views/intents/adaptive-view";

/** An alert rule that alerts now: "Too many errors  67%  above 50% · 12m ago". */
export interface AlertRow {
  id: string;
  name: string;
  value: string;
  condition: string;
  /** How long ago it started to alert; null when that is not known. */
  since: string | null;
  href: string;
}

/** A rule added lately that does not alert now: "Cost spike  Added 3m ago · no data yet". */
export interface AddedAlertRow {
  id: string;
  name: string;
  status: string;
  href: string;
}

/** The Overview's Alerts widget. Text only, so an MCP App view draws it as it is. */
export interface FocusedAlerts {
  /** Newest change first. */
  items: AlertRow[];
  href: string;
  newHref: string;
  /** Every rule of the project. Null when one alerts, or when it could not be read. */
  rules: AlertRuleCounts | null;
  /** With `overviewSetup`: the rules added this week that do not alert, newest first. */
  added?: AddedAlertRow[];
}

const ADDED_STATE: Record<AddedAlertRule["state"], string> = {
  no_data: "no data yet",
  ok: "quiet",
};

export function alertsWidget(
  projectId: string,
  rules: readonly AlertingRule[],
  counts: AlertRuleCounts | null,
  now: Date,
  added?: readonly AddedAlertRule[],
): FocusedAlerts {
  return {
    items: rules.map((rule) => {
      const unit = unitOf(rule.query);
      return {
        id: rule.id,
        name: rule.name,
        value: rule.lastValue === null ? MISSING : measuredText(rule.lastValue, unit),
        condition: `${rule.operator} ${measuredText(rule.threshold, unit)}`,
        since: rule.stateChangedAt ? relativeTimeLabel(rule.stateChangedAt, now) : null,
        href: alertHref(projectId, rule.id),
      };
    }),
    href: alertsHref(projectId),
    newHref: newAlertHref(projectId),
    rules: counts,
    ...(added
      ? {
          added: added.map((rule) => ({
            id: rule.id,
            name: rule.name,
            status: `Added ${relativeTimeLabel(rule.createdAt, now)} · ${ADDED_STATE[rule.state]}`,
            href: alertHref(projectId, rule.id),
          })),
        }
      : {}),
  };
}
