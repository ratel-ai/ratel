import { and, eq, gt, inArray, lte } from "drizzle-orm";
import type { CardSeverity } from "@/lib/agents/cards/domain";
import type { getDb } from "@/lib/platform/db/client";
import { alertEvents, alertRules } from "@/lib/views/alerts/schema";
import type { AgentEventInput, EventSource } from "../types";

/**
 * Alerts as events: one event per state change of a rule (`alert_events`, written by the
 * `alerts_evaluate` drain step). A fire is `alert.fired`, a recovery `alert.recovered`, any
 * other change `alert.state_changed`. The change's id is the dedupe key.
 */

type Db = ReturnType<typeof getDb>;

const TYPE = { fire: "alert.fired", recovery: "alert.recovered" } as const;
const SEVERITY: Record<string, CardSeverity> = {
  "alert.fired": "high",
  "alert.recovered": "info",
  "alert.state_changed": "low",
};

export function alertsEventSource(db: () => Db): EventSource {
  return {
    name: "alerts",
    async collect({ projects, since, now }) {
      if (projects.length === 0) return [];
      const organizationOf = new Map(projects.map((p) => [p.projectId, p.organizationId]));
      const rows = await db()
        .select({
          event: alertEvents,
          rule: { id: alertRules.id, name: alertRules.name, projectId: alertRules.projectId },
        })
        .from(alertEvents)
        .innerJoin(alertRules, eq(alertRules.id, alertEvents.ruleId))
        .where(
          and(
            inArray(alertRules.projectId, [...organizationOf.keys()]),
            gt(alertEvents.at, since),
            lte(alertEvents.at, now),
          ),
        );
      return rows.map(({ event, rule }): AgentEventInput => {
        const type = event.notice ? TYPE[event.notice] : "alert.state_changed";
        return {
          projectId: rule.projectId,
          organizationId: organizationOf.get(rule.projectId) ?? "",
          source: "alerts",
          type,
          occurredAt: event.at,
          subjects: [{ kind: "alert_rule", id: rule.id, name: rule.name }],
          payload: {
            from: event.fromState,
            to: event.toState,
            value: event.value,
            operator: event.operator,
            threshold: event.threshold,
            windowMinutes: event.windowMinutes,
          },
          severity: SEVERITY[type],
          dedupeKey: `alert:${event.id}`,
        };
      });
    },
  };
}
