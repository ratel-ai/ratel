import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { type MetricQuery, metricQuery } from "@/lib/contracts/query";
import { seedTraceSummaries } from "@/lib/platform/clickhouse/seed/test-support";
import { testProcessClickHouse } from "@/lib/platform/clickhouse/test-support";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { metricSeams } from "@/lib/synthesis/metrics/query";
import { sqlQueryRunner } from "@/lib/synthesis/rql/query";
import { createRqlGate } from "@/lib/synthesis/rql/run";
import {
  createProcessRqlClickHouse,
  type RqlTestClickHouse,
} from "@/lib/synthesis/rql/tests/clickhouse-support";
import { changeAlert } from "@/lib/views/alerts/actions";
import { deliverAlerts } from "@/lib/views/alerts/deliver";
import { evaluateAlerts } from "@/lib/views/alerts/evaluate";
import { memoryNotifier } from "@/lib/views/alerts/notifier";
import { alertFormQuery } from "@/lib/views/alerts/parse-rule";
import { alertsStep } from "@/lib/views/alerts/register";
import * as alerts from "@/lib/views/alerts/store";
import type { AlertDraft } from "@/lib/views/alerts/types";
import { formQuery } from "@/lib/views/dashboards/metric-rql";
import { createDashboard } from "@/lib/views/dashboards/store";
import { formOf } from "@/lib/views/dashboards/widget";
import { loadIncidentChart, loadIncidentMatches, readIncident } from "@/lib/views/incidents/page";
import { incidentsPruneStep } from "@/lib/views/incidents/register";
import { getIncident, listIncidents, pruneIncidents } from "@/lib/views/incidents/store";

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OTHER = "33333333-3333-4333-8333-333333333333";
const START = new Date("2026-11-24T10:00:00Z");
const DRAFT: AlertDraft = {
  name: "Too many errors",
  query: alertFormQuery(formOf(metricQuery("error_rate", "rate"))),
  operator: "above",
  threshold: 0.5,
  windowMinutes: 5,
  destinationIds: [],
};

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;
let rql: RqlTestClickHouse;
let now: Date;
let n = 0;

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema }) as unknown as ReturnType<typeof getDb>;
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'Agent', 'agent'), ('${OTHER}', '${ORG}', 'Other', 'other');
  `);
  rql = await createProcessRqlClickHouse();
  metricSeams.sql = sqlQueryRunner({
    run: {
      executor: rql.executor,
      gate: createRqlGate(),
      observe: async () => {},
      organizationOf: async () => ORG,
    },
    alertGate: createRqlGate(1),
  });
});
beforeEach(async () => {
  now = START;
  await client.exec("delete from alert_incidents; delete from alert_rules; delete from dashboards");
  await testProcessClickHouse()?.client.command({ query: "TRUNCATE TABLE traces" });
});
after(async () => {
  await rql.drop();
  await client.close();
});

test("a fire opens one incident with the condition of the fire; the peak follows; a recovery resolves it", async () => {
  const id = await rule();
  const { tick, tracked } = stepper();

  await traces(1, 0);
  await tick();
  assert.deepEqual(await listIncidents(PROJECT, db), []);

  later(1);
  await traces(0, 2);
  await tick();
  const [opened] = await listIncidents(PROJECT, db);
  assert.ok(opened);
  const [fire] = await alerts.listAlertEvents(PROJECT, id, db);
  assert.deepEqual(
    {
      ruleId: opened.ruleId,
      ruleName: opened.ruleName,
      query: opened.query,
      condition: [opened.operator, opened.threshold, opened.windowMinutes],
      openedAt: opened.openedAt,
      fireValue: round(opened.fireValue),
      peakValue: round(opened.peakValue),
      resolvedAt: opened.resolvedAt,
      fireEventId: opened.fireEventId,
    },
    {
      ruleId: id,
      ruleName: DRAFT.name,
      query: DRAFT.query,
      condition: ["above", 0.5, 5],
      openedAt: now,
      fireValue: 67,
      peakValue: 67,
      resolvedAt: null,
      fireEventId: fire.id,
    },
  );

  // A later change of the rule does not change what fired.
  await alerts.updateAlertRule(PROJECT, id, { ...DRAFT, name: "Renamed", threshold: 0.6 }, "u", db);
  later(1);
  await traces(0, 4);
  await tick();
  const worse = await getIncident(PROJECT, opened.id, db);
  assert.equal(round(worse?.peakValue ?? 0), 86);
  assert.deepEqual(worse?.peakAt, now);
  assert.deepEqual([worse?.ruleName, worse?.threshold], [DRAFT.name, 0.5]);

  // No data keeps it open, and keeps the peak.
  later(6);
  await tick();
  assert.equal((await alerts.getAlertRule(PROJECT, id, db))?.state, "no_data");
  assert.equal((await getIncident(PROJECT, opened.id, db))?.resolvedAt, null);

  await traces(4, 0);
  later(1);
  await tick();
  const resolved = await getIncident(PROJECT, opened.id, db);
  const [recovery] = await alerts.listAlertEvents(PROJECT, id, db);
  assert.equal(recovery.notice, "recovery");
  assert.deepEqual(
    [resolved?.resolvedAt, resolved?.resolution, resolved?.recoveryEventId],
    [now, "recovered", recovery.id],
  );
  assert.equal(round(resolved?.peakValue ?? 0), 86);
  assert.deepEqual(
    tracked.filter((event) => event.startsWith("feature.alerts.incident")),
    ["feature.alerts.incident_opened", "feature.alerts.incident_resolved"],
  );

  // Its page: what fired, when it peaked, the silence and the recovery, over its window.
  const page = await readIncident(PROJECT, opened.id, { db, now });
  assert.ok(page);
  const minute = (m: number) => new Date(START.getTime() + m * 60_000);
  assert.deepEqual(
    page.timeline.map(({ kind, at, value }) => [kind, at, value === null ? null : round(value)]),
    [
      ["fire", minute(1), 67],
      ["peak", minute(2), 86],
      ["no_data", minute(8), null],
      ["recovery", minute(9), 0],
    ],
  );
  assert.deepEqual(page.window, {
    preset: "exact",
    from: minute(-9).toISOString(),
    to: minute(9).toISOString(),
  });
  assert.equal(page.links.alert, `/project/${PROJECT}/alerts/${id}`);
  assert.equal(page.links.check, "Failed traces");
  assert.equal(await readIncident(OTHER, opened.id, { db, now }), null);
  // Its matching traces are the failed ones of its window; its chart is the error rate by the hour.
  const matches = await loadIncidentMatches(page);
  assert.equal(matches?.rows.length, 6);
  const chart = await loadIncidentChart(page.incident, now);
  assert.equal(chart?.result.bucket, "hour");
  assert.ok(chart?.result.series[0].values.some((value) => (value ?? 0) > 0.5));

  // The next fire is a new incident, listed first while it is open.
  later(6);
  await traces(0, 3);
  await tick();
  const list = await listIncidents(PROJECT, db);
  assert.deepEqual(
    list.map(({ resolvedAt }) => resolvedAt === null),
    [true, false],
  );
  assert.deepEqual(await listIncidents(OTHER, db), []);
  assert.equal(await getIncident(OTHER, opened.id, db), null);
  // The alert page lists its rule's incidents only.
  assert.equal((await listIncidents(PROJECT, db, { ruleId: id })).length, 2);
  assert.deepEqual(await listIncidents(PROJECT, db, { ruleId: OTHER }), []);
});

test("after an edit of its query, operator or window, the rule's values no longer move the peak", async () => {
  const id = await rule();
  const { tick } = stepper();
  await traces(0, 2);
  await tick();
  const [incident] = await listIncidents(PROJECT, db);
  // The count of traces still breaches, but 3 is no error rate.
  await alerts.updateAlertRule(
    PROJECT,
    id,
    { ...DRAFT, query: metric("trace_count", "count"), threshold: 1 },
    "u",
    db,
  );
  later(1);
  await traces(0, 1);
  await tick();
  assert.equal((await alerts.getAlertRule(PROJECT, id, db))?.state, "alerting");
  const kept = await getIncident(PROJECT, incident.id, db);
  assert.deepEqual([kept?.peakValue, kept?.peakAt, kept?.resolvedAt], [1, START, null]);
});

test("a rule of an older stored shape, saved again unchanged, still moves the peak", async () => {
  const id = await rule({ query: metric("trace_count", "count"), threshold: 1 });
  await client.query("update alert_rules set query = $1::jsonb where id = $2", [
    JSON.stringify(metricQuery("trace_count", "count")),
    id,
  ]);
  const { tick } = stepper();
  await traces(2, 0);
  await tick();
  // A threshold-only change saves the query as the rule reads it (the shape of a save).
  const saved = await alerts.getAlertRule(PROJECT, id, db);
  assert.ok(saved?.query);
  await alerts.updateAlertRule(
    PROJECT,
    id,
    { ...DRAFT, query: saved.query, threshold: 1.5, operator: "above" },
    "u",
    db,
  );
  later(1);
  await traces(8, 0);
  await tick();
  const [incident] = await listIncidents(PROJECT, db);
  assert.deepEqual([incident?.fireValue, incident?.peakValue], [2, 10]);
});

test("a fire resolves an incident left open while the rule did not fire, then opens its own", async () => {
  const id = await rule();
  await client.query(
    `insert into alert_incidents (project_id, rule_id, rule_name, query, operator, threshold, window_minutes, opened_at, fire_value, peak_value, peak_at)
     values ($1, $2, 'Old', '{}', 'above', 0.5, 5, $3, 1, 1, $3)`,
    [PROJECT, id, new Date(START.getTime() - 86_400_000)],
  );
  const { tick, tracked } = stepper();
  await traces(0, 2);
  await tick();
  const [opened, stale] = await listIncidents(PROJECT, db);
  assert.deepEqual(
    [opened.ruleName, opened.resolvedAt, stale.ruleName, stale.resolvedAt, stale.resolution],
    [DRAFT.name, null, "Old", now, "recovered"],
  );
  assert.equal(stale.recoveryEventId, null);
  assert.ok(tracked.includes("feature.alerts.incident_opened"));
});

test("a person who deletes a firing rule resolves its incident, with one event", async () => {
  const id = await rule();
  const { tick } = stepper();
  await traces(0, 2);
  await tick();
  const [incident] = await listIncidents(PROJECT, db);
  const resolved: object[] = [];
  const result = await changeAlert(
    { projectId: PROJECT, action: "delete", ruleId: id },
    {
      content: "allowed",
      getSession: async () => ({ user: { id: "u", externalId: "ext" } }),
      findProjectScope: async (projectId) => ({
        project: { id: projectId },
        organization: { id: ORG },
      }),
      isRestricted: async () => false,
      store: {
        createAlertRule: (p, d, a) => alerts.createAlertRule(p, d, a, db),
        updateAlertRule: (p, i, d, a) => alerts.updateAlertRule(p, i, d, a, db),
        setAlertRuleEnabled: (p, i, e, a) => alerts.setAlertRuleEnabled(p, i, e, a, db),
        deleteAlertRule: (p, i) => alerts.deleteAlertRule(p, i, db),
      },
      observe: async () => {},
      observeIncidentResolved: async (fields) => {
        resolved.push(fields);
      },
    },
  );
  assert.ok(result.ok);
  assert.deepEqual(resolved, [
    {
      project_id: PROJECT,
      organization_id: ORG,
      rule_id: id,
      incident_id: incident.id,
      actor: "ext",
    },
  ]);
});

test("a rule below a threshold keeps its lowest value as the peak", async () => {
  await rule({ query: metric("trace_count", "count"), operator: "below", threshold: 5 });
  const { tick } = stepper();
  await traces(3, 0);
  await tick();
  later(6);
  await traces(1, 0);
  await tick();
  const [incident] = await listIncidents(PROJECT, db);
  assert.deepEqual([incident?.fireValue, incident?.peakValue], [3, 1]);
});

test("a paused rule keeps its incident open; a deleted rule resolves it and the incident stays", async () => {
  const id = await rule();
  const { tick } = stepper();
  await traces(0, 2);
  await tick();
  const [incident] = await listIncidents(PROJECT, db);
  assert.ok(incident);

  await alerts.setAlertRuleEnabled(PROJECT, id, false, "u", db);
  assert.equal((await getIncident(PROJECT, incident.id, db))?.resolvedAt, null);

  later(2);
  assert.ok(await alerts.deleteAlertRule(PROJECT, id, db, () => now));
  const kept = await getIncident(PROJECT, incident.id, db);
  assert.deepEqual(
    [kept?.ruleId, kept?.ruleName, kept?.resolution, kept?.resolvedAt],
    [null, DRAFT.name, "rule_deleted", now],
  );
  // The fire's history row went with the rule.
  assert.equal(kept?.fireEventId, null);
});

test("related dashboards: pinned on the rule, and those with a widget on the rule's measure and filters", async () => {
  const errors = metricQuery("error_rate", "rate");
  const prod = metricQuery("error_rate", "rate", { filters: { environments: ["prod"] } });
  const pinned = await dashboard("Pinned", [metricQuery("cost", "sum")]);
  const same = await dashboard("Errors", [metricQuery("latency", "p95"), errors]);
  const narrower = await dashboard("Prod errors", [prod]);
  await dashboard("Cost", [metricQuery("cost", "sum")]);
  await dashboard("Other project", [errors], OTHER);

  const id = await rule({ dashboardIds: [pinned.id, same.id] });
  assert.deepEqual(
    (await alerts.getAlertRule(PROJECT, id, db))?.dashboardIds.sort(),
    [pinned.id, same.id].sort(),
  );
  const { tick } = stepper();
  await traces(0, 2);
  await tick();
  const [incident] = await listIncidents(PROJECT, db);
  const detail = await getIncident(PROJECT, incident.id, db, { related: true });
  assert.deepEqual(
    detail?.related?.map(({ name, reason, widgetIds }) => [name, reason, widgetIds.length]),
    [
      ["Pinned", "pinned", 0],
      ["Errors", "pinned", 1],
    ],
  );

  // Without the pins, the measure finds the same one; a widget narrower than the rule is left out.
  await alerts.updateAlertRule(PROJECT, id, { ...DRAFT, dashboardIds: [] }, "u", db);
  const unpinned = await getIncident(PROJECT, incident.id, db, { related: true });
  assert.deepEqual(
    unpinned?.related?.map(({ id: dashboardId, reason }) => [dashboardId, reason]),
    [[same.id, "measure"]],
  );
  assert.notEqual(narrower.id, same.id);
});

test("retention: a resolved incident older than 90 days is pruned; an open one never is", async () => {
  const id = await rule();
  const { tick } = stepper();
  await traces(0, 2);
  await tick();
  later(6);
  await traces(2, 0);
  await tick();
  later(1);
  await traces(0, 5);
  await tick();
  const [open, resolved] = await listIncidents(PROJECT, db);
  assert.equal(open.resolvedAt, null);
  assert.ok(resolved.resolvedAt);
  await client.query("update alert_incidents set opened_at = opened_at - interval '200 days'");
  await client.query(
    "update alert_incidents set resolved_at = resolved_at - interval '91 days' where resolved_at is not null",
  );
  const step = incidentsPruneStep(() => pruneIncidents({ now: () => now }, db));
  assert.deepEqual(await step.run(), { alertIncidentsPruned: 1 });
  assert.deepEqual(
    (await listIncidents(PROJECT, db)).map(({ id: incidentId }) => incidentId),
    [open.id],
  );
  assert.ok(id);
});

test("the migration opens an incident for each rule that fires already", async () => {
  const id = await rule();
  await traces(0, 2);
  await evaluateAlerts({ now: () => now }, db);
  await client.exec("delete from alert_incidents");
  const migration = readFileSync(
    join(process.cwd(), "src/lib/platform/db/migrations/0160_alert_incidents.sql"),
    "utf8",
  );
  const backfill = migration.slice(migration.indexOf("-- Backfill"));
  await client.exec(backfill);
  await client.exec(backfill);
  const [incident] = await listIncidents(PROJECT, db);
  const [fire] = await alerts.listAlertEvents(PROJECT, id, db);
  assert.deepEqual(
    [incident?.ruleId, incident?.openedAt, incident?.fireEventId, round(incident?.peakValue ?? 0)],
    [id, now, fire.id, 100],
  );
  assert.deepEqual(incident?.peakAt, now);
  assert.equal((await listIncidents(PROJECT, db)).length, 1);

  // A last value worse than the fire's is the peak, at the last evaluation; "below" keeps the lowest.
  const later = new Date(now.getTime() + 600_000);
  await client.exec("delete from alert_incidents");
  await client.query(
    "update alert_rules set last_value = 3, last_evaluated_at = $1 where id = $2",
    [later, id],
  );
  await client.query("update alert_events set value = 2 where id = $1", [fire.id]);
  await client.exec(backfill);
  const [worse] = await listIncidents(PROJECT, db);
  assert.deepEqual([worse?.fireValue, worse?.peakValue, worse?.peakAt], [2, 3, later]);

  await client.exec("delete from alert_incidents");
  await client.query("update alert_rules set operator = 'below' where id = $1", [id]);
  await client.query("update alert_events set operator = 'below' where id = $1", [fire.id]);
  await client.exec(backfill);
  const [lowest] = await listIncidents(PROJECT, db);
  assert.deepEqual([lowest?.fireValue, lowest?.peakValue, lowest?.peakAt], [2, 2, now]);
});

async function rule(over: Partial<AlertDraft> = {}) {
  const id = await alerts.createAlertRule(PROJECT, { ...DRAFT, ...over }, "u", db);
  assert.ok(id);
  return id;
}

async function dashboard(name: string, queries: MetricQuery[], projectId = PROJECT) {
  const created = await createDashboard(
    {
      projectId,
      name,
      updatedBy: "u",
      updatedByName: null,
      widgets: queries.map((query, i) => ({
        id: `w${i}`,
        title: "",
        chart: "line",
        query: formQuery(formOf(query), "line", "hour"),
        layout: { x: 0, y: i * 4, w: 6, h: 4 },
      })),
    },
    db,
  );
  assert.ok(created);
  return created;
}

/** `ok` traces that succeeded and `failed` that failed, just before now. */
async function traces(ok: number, failed: number) {
  const at = new Date(now.getTime() - 1000);
  const rows = [...Array(ok).fill(false), ...Array(failed).fill(true)];
  await seedTraceSummaries(
    rows.map((hasError) => ({
      projectId: PROJECT,
      traceId: `t${n++}`,
      startedAt: at,
      durationMs: 500,
      hasError,
      inputTokens: 1,
      outputTokens: 1,
      costUsd: "0",
      spansMaxReceivedAt: at,
      updatedAt: at,
    })),
  );
}

function later(minutes: number) {
  now = new Date(now.getTime() + minutes * 60_000);
}

function round(value: number) {
  return Math.round(value * 100);
}

function metric(...args: Parameters<typeof metricQuery>) {
  return alertFormQuery(formOf(metricQuery(...args)));
}

function stepper() {
  const notifier = memoryNotifier();
  const tracked: string[] = [];
  const step = alertsStep({
    evaluate: () => evaluateAlerts({ now: () => now }, db),
    deliver: () => deliverAlerts(notifier, { now: () => now }, db),
    track: async (event) => {
      tracked.push(event);
    },
  });
  return { tick: () => step.run(), tracked };
}
