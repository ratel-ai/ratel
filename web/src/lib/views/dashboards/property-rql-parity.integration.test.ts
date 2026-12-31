import assert from "node:assert/strict";
import { test } from "node:test";
import { metricQuery } from "@/lib/contracts/query";
import { QueryError, runQuery } from "@/lib/synthesis/metrics/query";
import { PARITY_WINDOW, PROJECT } from "@/lib/synthesis/metrics/test-support";
import { loadWidget } from "@/lib/views/dashboards/data";
import { formQuery, metricAsRql } from "@/lib/views/dashboards/metric-rql";
import { formOf } from "@/lib/views/dashboards/widget";
import { database, propertyParityMatrix, rows, sqlQuery } from "./property-rql-parity-suite";

/** Trace properties in the metric form against RQL written by hand, and the first share of the matrix. */

test("the form with a property filter and group-by gives the numbers of the RQL written by hand", async () => {
  const form = formOf(
    metricQuery("trace_count", "count", {
      dimensions: [{ property: "plan" }],
      filters: { properties: { organization: ["acme"] } },
    }),
  );
  const byForm = await rows(metricAsRql(form, "table", "day"));
  const byHand = await rows(
    "select properties['plan'], count(*) from traces where properties['organization'] = 'acme' and properties['plan'] is not null group by properties['plan']",
  );
  // t1 and t7 are acme on plan pro, t2 acme on plan team.
  assert.deepEqual(byForm, { pro: 2, team: 1 });
  assert.deepEqual(byHand, byForm);

  const latency = formOf(
    metricQuery("latency", "p95", {
      dimensions: [{ property: "organization" }],
      filters: { properties: { plan: ["pro"] } },
    }),
  );
  assert.deepEqual(
    await rows(metricAsRql(latency, "table", "day")),
    await rows(
      "select properties['organization'] as org, p95(duration_ms) from traces where properties['plan'] in ('pro') and properties['organization'] is not null group by org",
    ),
  );
});

propertyParityMatrix(import.meta.filename);

test("the form's task filter and group-by give the numbers of the RQL written by hand, of the project only", async () => {
  const form = formOf(
    metricQuery("trace_count", "count", {
      dimensions: ["task"],
      filters: { properties: { organization: ["acme"] } },
    }),
  );
  const byForm = await rows(metricAsRql(form, "table", "day"));
  const byHand = await rows(
    "select each(tasks) as task, count(*) from traces where properties['organization'] = 'acme' group by task",
  );
  // t1 ran in checkout (its own turn) and refund (a step of a runtime turn), t2 in refund.
  assert.deepEqual(byForm, { checkout: 1, refund: 2 });
  assert.deepEqual(byHand, byForm);
  const filtered = formOf(metricQuery("latency", "avg", { filters: { tasks: ["checkout"] } }));
  assert.deepEqual(
    await rows(metricAsRql(filtered, "number", "day").replace("select ", "select 'x', ")),
    await rows("select 'x', avg(duration_ms) from traces where contains(tasks, 'checkout')"),
  );
  // The other project's run of t3 is no task of this project.
  const all = await rows("select each(tasks) as task, count(*) from traces group by task");
  assert.deepEqual(Object.keys(all).sort(), ["checkout", "refund"]);
  const byTask = await runQuery(
    PROJECT,
    metricQuery("trace_count", "count", { dimensions: ["task"] }),
    PARITY_WINDOW,
    database.db,
  );
  assert.deepEqual(byTask.series.map(({ groups }) => groups[0].value).sort(), [
    "checkout",
    "refund",
  ]);
});

test("a property that is not indexed is refused with its name and the fix, by the form and by RQL", async () => {
  const notIndexed = async (run: () => Promise<unknown>) => {
    const error = await run().then(
      () => assert.fail("ran"),
      (caught: unknown) => caught,
    );
    assert.ok(error instanceof QueryError);
    assert.equal(error.detail?.code, "property_not_indexed");
    assert.match(error.message, /tenant/);
    assert.match(error.detail?.fix ?? "", /index it in project settings/i);
  };
  const grouped = metricQuery("trace_count", "count", { dimensions: [{ property: "tenant" }] });
  const filtered = metricQuery("trace_count", "count", {
    filters: { and: [{ properties: { tenant: ["x"] } }] },
  });
  for (const query of [grouped, filtered]) {
    await notIndexed(() => runQuery(PROJECT, query, PARITY_WINDOW, database.db));
    await notIndexed(() =>
      runQuery(
        PROJECT,
        sqlQuery(metricAsRql(formOf(query), "table", "day")),
        { ...PARITY_WINDOW, content: "allowed" },
        database.db,
      ),
    );
  }
  // A page filter of the dashboard too.
  await notIndexed(() =>
    runQuery(
      PROJECT,
      metricQuery("trace_count", "count"),
      {
        ...PARITY_WINDOW,
        filter: { properties: { tenant: ["x"] } },
      },
      database.db,
    ),
  );
});

test("a widget on a property that is no longer indexed shows that state, not a database error", async () => {
  const widget = {
    title: "By plan",
    chart: "table" as const,
    query: formQuery(
      formOf(metricQuery("trace_count", "count", { dimensions: [{ property: "plan" }] })),
      "table",
      "day",
    ),
  };
  const before = await loadWidget(
    PROJECT,
    widget,
    { ...PARITY_WINDOW, content: "allowed" },
    database.db as never,
  );
  assert.equal(before?.kind, "sql");
  await database.client.query(
    "update trace_property_keys set state = 'detected' where name = 'plan'",
  );
  try {
    const after = await loadWidget(
      PROJECT,
      widget,
      { ...PARITY_WINDOW, content: "allowed" },
      database.db as never,
    );
    assert.deepEqual(after?.kind === "refused" && [after.code, after.property], [
      "property_not_indexed",
      "plan",
    ]);
  } finally {
    await database.client.query(
      "update trace_property_keys set state = 'indexed' where name = 'plan'",
    );
  }
});
