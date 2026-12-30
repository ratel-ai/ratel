import { and, asc, count, desc, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/platform/db/client";
import { lockProjectScope } from "@/lib/platform/db/project-lock";
import { storedQuery } from "@/lib/views/alerts/parse-rule";
import {
  alertDestinations,
  alertEvents,
  alertNotices,
  alertRuleDashboards,
  alertRuleDestinations,
  alertRules,
} from "@/lib/views/alerts/schema";
import {
  type AddedAlertRule,
  type AlertDraft,
  type AlertingRule,
  type AlertRule,
  type AlertRuleCounts,
  MAX_ALERT_RULES,
} from "@/lib/views/alerts/types";
import { dashboards } from "@/lib/views/dashboards/schema";
import { resolveIncident } from "@/lib/views/incidents/store";

export type AlertsDb = Pick<
  ReturnType<typeof getDb>,
  "select" | "insert" | "update" | "delete" | "transaction" | "execute"
>;

const RULE = {
  id: alertRules.id,
  projectId: alertRules.projectId,
  name: alertRules.name,
  query: alertRules.query,
  operator: alertRules.operator,
  threshold: alertRules.threshold,
  windowMinutes: alertRules.windowMinutes,
  enabled: alertRules.enabled,
  state: alertRules.state,
  firing: alertRules.firing,
  lastValue: alertRules.lastValue,
  lastError: alertRules.lastError,
  stateChangedAt: alertRules.stateChangedAt,
  destinationIds: sql<string[]>`array(
    select d.destination_id::text from alert_rule_destinations d
    where d.rule_id = ${sql.raw('"alert_rules"."id"')} order by 1)`,
  dashboardIds: sql<string[]>`array(
    select p.dashboard_id::text from alert_rule_dashboards p
    where p.rule_id = ${sql.raw('"alert_rules"."id"')} order by 1)`,
};

/** Oldest first, so the list does not move as rules change state. */
export async function listAlertRules(
  projectId: string,
  db: AlertsDb = getDb(),
): Promise<AlertRule[]> {
  const rows = await db
    .select(RULE)
    .from(alertRules)
    .where(eq(alertRules.projectId, projectId))
    .orderBy(asc(alertRules.createdAt), asc(alertRules.id));
  return rows.map(readRule);
}

/**
 * The rules that alert now, the most recent change first. A paused rule and a rule that needs
 * attention are not evaluated, so their last state says nothing about now: both are left out.
 */
export async function listAlertingRules(
  projectId: string,
  db: Pick<AlertsDb, "select"> = getDb(),
  limit: number = MAX_ALERT_RULES,
): Promise<AlertingRule[]> {
  const rows = await db
    .select({
      id: alertRules.id,
      name: alertRules.name,
      query: alertRules.query,
      operator: alertRules.operator,
      threshold: alertRules.threshold,
      lastValue: alertRules.lastValue,
      stateChangedAt: alertRules.stateChangedAt,
    })
    .from(alertRules)
    .where(
      and(
        eq(alertRules.projectId, projectId),
        eq(alertRules.enabled, true),
        eq(alertRules.state, "alerting"),
      ),
    )
    .orderBy(sql`${alertRules.stateChangedAt} desc nulls last`, asc(alertRules.id))
    .limit(limit);
  return rows.flatMap((row) => {
    const { query } = storedQuery(row.query);
    return query ? [{ ...row, query }] : [];
  });
}

/**
 * The rules added since `since` that are on and do not alert now, newest first: a rule just made
 * has no data to fire on, and the Overview still shows it. A rule that needs attention is left out.
 */
export async function listAddedAlertRules(
  projectId: string,
  since: Date,
  db: Pick<AlertsDb, "select"> = getDb(),
  limit = 5,
): Promise<AddedAlertRule[]> {
  const rows = await db
    .select({
      id: alertRules.id,
      name: alertRules.name,
      query: alertRules.query,
      state: alertRules.state,
      createdAt: alertRules.createdAt,
    })
    .from(alertRules)
    .where(
      and(
        eq(alertRules.projectId, projectId),
        eq(alertRules.enabled, true),
        ne(alertRules.state, "alerting"),
        gte(alertRules.createdAt, since),
      ),
    )
    .orderBy(desc(alertRules.createdAt), asc(alertRules.id))
    .limit(limit);
  return rows.flatMap(({ query, state, ...row }) =>
    storedQuery(query).query && state !== "alerting" ? [{ ...row, state }] : [],
  );
}

export async function getAlertRule(
  projectId: string,
  id: string,
  db: AlertsDb = getDb(),
): Promise<AlertRule | null> {
  const [row] = await db.select(RULE).from(alertRules).where(inProject(projectId, id));
  return row ? readRule(row) : null;
}

export async function countAlertRules(
  projectId: string,
  db: Pick<AlertsDb, "select"> = getDb(),
): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(alertRules)
    .where(eq(alertRules.projectId, projectId));
  return row.n;
}

/** What an Overview without an alerting rule says of the rules there are. */
export async function countAlertRuleStates(
  projectId: string,
  db: Pick<AlertsDb, "select"> = getDb(),
): Promise<AlertRuleCounts> {
  const on = sql`${alertRules.enabled}`;
  const [row] = await db
    .select({
      total: count(),
      on: sql<number>`(count(*) filter (where ${on}))::int`,
      noData: sql<number>`(count(*) filter (where ${on} and ${alertRules.state} = 'no_data'))::int`,
    })
    .from(alertRules)
    .where(eq(alertRules.projectId, projectId));
  return row;
}

/**
 * Null when the project has `MAX_ALERT_RULES` already. The count and the insert are one transaction
 * under the project's lock, so creates at the same time never pass the limit.
 */
export async function createAlertRule(
  projectId: string,
  draft: AlertDraft,
  actor: string,
  db: AlertsDb = getDb(),
): Promise<string | null> {
  const { destinationIds, dashboardIds = [], ...rule } = draft;
  return db.transaction(async (tx) => {
    await lockProjectScope(tx, "alert_rules", projectId);
    if ((await countAlertRules(projectId, tx)) >= MAX_ALERT_RULES) return null;
    const [row] = await tx
      .insert(alertRules)
      .values({ ...rule, projectId, createdBy: actor, updatedBy: actor })
      .returning({ id: alertRules.id });
    await setDestinations(tx, projectId, row.id, destinationIds);
    await setDashboards(tx, projectId, row.id, dashboardIds);
    return row.id;
  });
}

/**
 * False when the project has no such rule, as for every change below. The next tick evaluates it.
 * A draft without `dashboardIds` keeps the pins. An open incident keeps the condition of its fire.
 */
export async function updateAlertRule(
  projectId: string,
  id: string,
  draft: AlertDraft,
  actor: string,
  db: AlertsDb = getDb(),
): Promise<boolean> {
  const { destinationIds, dashboardIds, ...rule } = draft;
  return db.transaction(async (tx) => {
    const rows = await tx
      .update(alertRules)
      .set({ ...rule, lastEvaluatedAt: null, updatedBy: actor, updatedAt: sql`now()` })
      .where(inProject(projectId, id))
      .returning({ id: alertRules.id });
    if (rows.length === 0) return false;
    await setDestinations(tx, projectId, id, destinationIds);
    if (dashboardIds) await setDashboards(tx, projectId, id, dashboardIds);
    return true;
  });
}

export async function setAlertRuleEnabled(
  projectId: string,
  id: string,
  enabled: boolean,
  actor: string,
  db: AlertsDb = getDb(),
): Promise<boolean> {
  const rows = await db
    .update(alertRules)
    .set({ enabled, lastEvaluatedAt: null, updatedBy: actor, updatedAt: sql`now()` })
    .where(inProject(projectId, id))
    .returning({ id: alertRules.id });
  return rows.length > 0;
}

/**
 * The rule and its history go; its open incident is resolved (`rule_deleted`) in the same
 * transaction and stays, with the rule's name and condition. A paused rule keeps its incident open,
 * as it keeps `firing`. Null when the project has no such rule.
 */
export async function deleteAlertRule(
  projectId: string,
  id: string,
  db: AlertsDb = getDb(),
  now: () => Date = () => new Date(),
): Promise<{ resolvedIncidentId: string | null } | null> {
  return db.transaction(async (tx) => {
    // The row lock first: an evaluation of the rule waits, or is waited for.
    const [rule] = await tx
      .select({ id: alertRules.id })
      .from(alertRules)
      .where(inProject(projectId, id))
      .for("update");
    if (!rule) return null;
    const resolvedIncidentId = await resolveIncident(tx, id, {
      at: now(),
      resolution: "rule_deleted",
    });
    await tx.delete(alertRules).where(inProject(projectId, id));
    return { resolvedIncidentId };
  });
}

export const HISTORY_LIMIT = 50;

/** The newest state changes of a rule. */
export async function listAlertEvents(
  projectId: string,
  ruleId: string,
  db: AlertsDb = getDb(),
  limit: number = HISTORY_LIMIT,
) {
  return db
    .select({
      id: alertEvents.id,
      fromState: alertEvents.fromState,
      toState: alertEvents.toState,
      value: alertEvents.value,
      operator: alertEvents.operator,
      threshold: alertEvents.threshold,
      windowMinutes: alertEvents.windowMinutes,
      at: alertEvents.at,
      notice: alertEvents.notice,
      delivery: alertEvents.delivery,
      attempts: alertEvents.attempts,
      sentTo: alertEvents.sentTo,
      error: alertEvents.error,
    })
    .from(alertEvents)
    .innerJoin(alertRules, eq(alertRules.id, alertEvents.ruleId))
    .where(and(eq(alertRules.projectId, projectId), eq(alertEvents.ruleId, ruleId)))
    .orderBy(desc(alertEvents.at), desc(alertEvents.id))
    .limit(limit);
}

export type AlertEvent = Awaited<ReturnType<typeof listAlertEvents>>[number];

/** How long a state change is kept (the owner's choice). */
export const ALERT_HISTORY_DAYS = 90;
/** Rows one prune deletes at most, so a long backlog never makes one long statement. */
const PRUNE_LIMIT = 5_000;

/**
 * Retention: one bounded batch of the state changes older than `ALERT_HISTORY_DAYS`, the oldest
 * first. A message still pending is kept: `deliverAlerts` expires it. Returns the rows deleted.
 */
export async function pruneAlertEvents(
  { now = () => new Date(), limit = PRUNE_LIMIT }: { now?: () => Date; limit?: number } = {},
  db: Pick<AlertsDb, "execute"> = getDb(),
): Promise<number> {
  const before = new Date(now().getTime() - ALERT_HISTORY_DAYS * 86_400_000);
  const result = await db.execute(sql`
    delete from ${alertEvents}
    where id in (
      select id from ${alertEvents}
      where ${alertEvents.at} < ${before.toISOString()}::timestamptz
        and ${alertEvents.delivery} <> 'pending'
      order by ${alertEvents.at}
      limit ${limit}
    )
    returning id
  `);
  const notices = await db.execute(sql`
    delete from ${alertNotices}
    where id in (
      select id from ${alertNotices}
      where ${alertNotices.at} < ${before.toISOString()}::timestamptz
        and ${alertNotices.delivery} <> 'pending'
      order by ${alertNotices.at}
      limit ${limit}
    )
    returning id
  `);
  return result.rows.length + notices.rows.length;
}

/** The project's own destinations only; an unknown one is left out. */
async function setDestinations(
  tx: Pick<AlertsDb, "select" | "insert" | "delete">,
  projectId: string,
  ruleId: string,
  destinationIds: readonly string[],
): Promise<void> {
  await tx.delete(alertRuleDestinations).where(eq(alertRuleDestinations.ruleId, ruleId));
  if (destinationIds.length === 0) return;
  const known = await tx
    .select({ destinationId: alertDestinations.id })
    .from(alertDestinations)
    .where(
      and(
        eq(alertDestinations.projectId, projectId),
        inArray(alertDestinations.id, [...destinationIds]),
      ),
    );
  if (known.length > 0)
    await tx
      .insert(alertRuleDestinations)
      .values(known.map(({ destinationId }) => ({ ruleId, destinationId })));
}

/** The project's own dashboards only; an unknown one is left out. */
async function setDashboards(
  tx: Pick<AlertsDb, "select" | "insert" | "delete">,
  projectId: string,
  ruleId: string,
  dashboardIds: readonly string[],
): Promise<void> {
  await tx.delete(alertRuleDashboards).where(eq(alertRuleDashboards.ruleId, ruleId));
  if (dashboardIds.length === 0) return;
  const known = await tx
    .select({ dashboardId: dashboards.id })
    .from(dashboards)
    .where(and(eq(dashboards.projectId, projectId), inArray(dashboards.id, [...dashboardIds])));
  if (known.length > 0)
    await tx
      .insert(alertRuleDashboards)
      .values(known.map(({ dashboardId }) => ({ ruleId, dashboardId })));
}

function readRule<R extends { query: unknown }>(row: R) {
  return { ...row, ...storedQuery(row.query) };
}

function inProject(projectId: string, id: string) {
  return and(eq(alertRules.projectId, projectId), eq(alertRules.id, id));
}
