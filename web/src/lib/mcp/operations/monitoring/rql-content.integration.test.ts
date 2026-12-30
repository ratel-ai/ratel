import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import type { McpAuthContext } from "@/lib/mcp/auth";
import type { DispatchResult, DispatchSuccess } from "@/lib/mcp/dispatch";
import type { McpErrorBody } from "@/lib/mcp/errors";
import { READ_ONLY_SCOPES } from "@/lib/platform/api-keys/scopes";
import { seedSpans } from "@/lib/platform/clickhouse/seed/test-support";
import { warmParser } from "@/lib/synthesis/rql/adapters/pgsql-ast-parser";
import { RQL_VERSION } from "@/lib/synthesis/rql/compile";
import { WITHHELD_VALUE } from "@/lib/synthesis/rql/domain/error-code";
import { alertWriteOperations } from "./alerts";
import { dashboardReadOperations, dashboardWriteOperations } from "./dashboards";
import { rqlOperations } from "./rql";
import {
  insertTrace,
  KEY_AUTH,
  type Monitoring,
  monitoring,
  NOW,
  ORG,
  PROJECT,
  personAuth,
} from "./test-support";

/**
 * RQL follows the content access of the caller, from the tool to ClickHouse: captured text is read
 * by a signed-in member, and by an API key or the project's agent as `mayReadContent` says.
 */

const TRACE = "a".repeat(32);
const SECRET = "synthetic-captured-text";
const SECRET_ERROR = `Failed: ${SECRET}`;
const ARGUMENTS = "attributes['gen_ai.tool.call.arguments']";
const RESULT = "attributes['gen_ai.tool.call.result']";

const READ_KEY = { ...KEY_AUTH, scopes: [...READ_ONLY_SCOPES] } as McpAuthContext;
const CONTENT_KEY = {
  ...KEY_AUTH,
  scopes: [...READ_ONLY_SCOPES, "content:read"],
} as McpAuthContext;
/** A key that changes alerts, with no content permission. */
const WRITE_KEY = {
  ...KEY_AUTH,
  scopes: [...READ_ONLY_SCOPES, "mcp:write"],
} as McpAuthContext;
const AGENT: McpAuthContext = {
  kind: "project-agent",
  projectId: PROJECT,
  organization: { id: ORG, slug: "acme", effectivePlan: "pro" },
};

let m: Monitoring;

before(async () => {
  await warmParser();
  m = await monitoring((deps) => [
    ...rqlOperations(deps),
    ...dashboardReadOperations(deps),
    ...dashboardWriteOperations(deps),
    ...alertWriteOperations(deps),
  ]);
  const at = new Date(NOW.getTime() - 3_600_000);
  await m.client.exec(
    `insert into trace_property_keys (project_id, name, state, source, seen_count) values
       ('${PROJECT}', 'app.plan', 'indexed', 'user', 1),
       ('${PROJECT}', 'app.team', 'detected', 'user', 1),
       ('${PROJECT}', 'release', 'indexed', 'standard', 1),
       ('${PROJECT}', 'organization', 'indexed', 'standard', 1)`,
  );
  await insertTrace(m.client, TRACE, 100, true, {
    properties: { "app.plan": "pro", release: "1.0.0", organization: "acme" },
  });
  await seedSpans([
    {
      id: randomUUID(),
      projectId: PROJECT,
      traceId: TRACE,
      spanId: "1".padStart(16, "0"),
      name: "execute_tool lookup",
      kind: 1,
      spanClass: "tool",
      operationName: "execute_tool",
      startedAt: at,
      endedAt: at,
      durationMs: 1,
      statusCode: 2,
      attributes: {
        "gen_ai.tool.name": "lookup",
        "error.type": "timeout",
        "gen_ai.tool.call.arguments": SECRET,
        "gen_ai.tool.call.result": SECRET,
        "app.plan": "pro",
        "app.team": SECRET,
      },
      properties: { "app.plan": "pro", release: "1.0.0", organization: "acme" },
    },
  ]);
});
after(() => m.client.close());

/** The content reading of the project, as an admin sets it in Settings. */
function optIn(on: boolean) {
  m.set.contentOptIn = on;
}

const sql = (text: string) => ({ version: 1, kind: "sql", text, rqlVersion: RQL_VERSION });

/** A call on the project, as any credential makes it. */
const ask = (id: string, params: object, auth: McpAuthContext) =>
  m.call(id, { projectId: PROJECT, ...params }, auth);

const rows = (result: DispatchResult) => {
  assert.ok(result.ok, JSON.stringify(result));
  return ((result as DispatchSuccess).data as { rows: unknown[][] }).rows;
};

function assertRefused(result: DispatchResult, what: string) {
  assert.ok(!result.ok, `${what} answered: ${JSON.stringify(result)}`);
  const { error, reason, message, fix } = result as McpErrorBody;
  assert.equal(error, "forbidden", what);
  assert.equal(reason, "no_content_access", what);
  assert.match(`${message} ${fix}`, /content:read/, what);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(SECRET), what);
}

test("run_rql refuses captured text for a key with no content permission, in each clause", async () => {
  optIn(true);
  for (const text of [
    `select ${RESULT} from events`,
    `select ${ARGUMENTS} as a from events`,
    "select attributes from events",
    "select * from events",
    "select count(attributes) from events",
    `select span_id from events where ${RESULT} like 'syn%'`,
    "select count(*) from events where attributes is not null",
    `select count(*) from events group by ${RESULT}`,
    `select type, count(*) from events group by type having max(${RESULT}) > 'a'`,
    `select span_id from events order by ${RESULT}`,
    `select count_if(${RESULT} = 'x') from events`,
    `select coalesce(${RESULT}, name) from events`,
    `select type, max(${RESULT}) as m from events group by type having m > 'a'`,
    `select t from (select ${RESULT} as t from events) as s`,
    `select count(*) from (select ${RESULT} as t from events) as s`,
    "select s.a['gen_ai.tool.call.result'] from (select attributes as a from events) as s",
    `select lag(${RESULT}) over (order by started_at) from events`,
    `select lag(name) over (partition by ${RESULT} order by started_at) from events`,
    `select lag(name) over (order by ${RESULT}) from events`,
    "select attributes['tool_arguments'] from events",
    "select attributes['app.team'] from events",
  ])
    assertRefused(await ask("run_rql", { text }, READ_KEY), text);
});

test("a key with no content permission reads the safe keys and the indexed keys", async () => {
  optIn(true);
  const text =
    "select attributes['gen_ai.tool.name'] as tool, attributes['error.type'] as error from events";
  assert.deepEqual(rows(await ask("run_rql", { text }, READ_KEY)), [["lookup", "timeout"]]);
  const own = "select attributes['app.plan'] as plan from events";
  assert.deepEqual(rows(await ask("run_rql", { text: own }, READ_KEY)), [["pro"]]);
});

test("trace properties read for each caller: in a select, a group, a filter and the page filter", async () => {
  optIn(false);
  for (const [name, value] of [
    ["release", "1.0.0"],
    ["organization", "acme"],
    ["app.plan", "pro"],
  ]) {
    const property = `properties['${name}']`;
    for (const text of [
      `select ${property} as v from traces`,
      `select ${property} as v from events where ${property} = '${value}'`,
      `select ${property} as v from traces group by v`,
    ])
      for (const auth of [READ_KEY, AGENT, personAuth()])
        assert.deepEqual(rows(await ask("run_rql", { text }, auth)), [[value]], text);
    const filtered = await ask(
      "query_monitoring",
      {
        query: sql("select count(*) as n from traces"),
        filters: { properties: { [name]: [value] } },
      },
      READ_KEY,
    );
    assert.ok(filtered.ok, JSON.stringify(filtered));
    assert.match(JSON.stringify(filtered.data), /"rows":\[\[1\]\]/);
  }
  const unindexed = {
    query: sql("select count(*) as n from traces"),
    filters: { properties: { "app.team": [SECRET] } },
  };
  const refused = await ask("query_monitoring", unindexed, READ_KEY);
  assert.ok(!refused.ok, "a filter on a property that is not indexed");
});

test("a member, a content key and the project's agent read captured text as the opt-in says", async () => {
  const text = `select ${RESULT} as result from events where ${ARGUMENTS} = '${SECRET}'`;
  optIn(true);
  for (const auth of [personAuth(), CONTENT_KEY, AGENT])
    assert.deepEqual(rows(await ask("run_rql", { text }, auth)), [[SECRET]], auth.kind);
  optIn(false);
  assert.deepEqual(rows(await ask("run_rql", { text }, personAuth())), [[SECRET]]);
  for (const auth of [CONTENT_KEY, AGENT])
    assertRefused(await ask("run_rql", { text }, auth), auth.kind);
});

test("query_monitoring and get_dashboard follow the caller too", async () => {
  optIn(true);
  const captured = sql(`select ${RESULT} as result from events`);
  const byPlan = sql(
    "select properties['app.plan'] as plan, count(*) as n from traces group by plan",
  );
  const monitor = (auth: McpAuthContext) => ask("query_monitoring", { query: captured }, auth);
  assertRefused(await monitor(READ_KEY), "query_monitoring");
  assert.match(JSON.stringify(await monitor(personAuth())), new RegExp(SECRET));

  const layout = { x: 0, y: 0, w: 6, h: 6 };
  const { dashboardId } = await m.data<{ dashboardId: string }>("import_dashboard", {
    document: {
      type: "ratel.dashboard",
      version: 1,
      name: "Results",
      widgets: [
        { title: "Results", chart: "table", query: captured, layout },
        { title: "Plans", chart: "table", query: byPlan, layout: { ...layout, x: 6 } },
      ],
    },
  });
  const summaries = async (auth: McpAuthContext) => {
    const read = await ask("get_dashboard", { dashboardId }, auth);
    assert.ok(read.ok, JSON.stringify(read));
    assert.doesNotMatch(
      JSON.stringify(read),
      new RegExp(auth === READ_KEY ? SECRET : "content:read"),
    );
    return (read.data as { widgets: { summary: string }[] }).widgets.map(({ summary }) => summary);
  };
  const [refused, plans] = await summaries(READ_KEY);
  assert.match(refused, /content:read/);
  assert.match(plans, /^1 row of 2 columns: plan, n/);
  assert.equal((await summaries(personAuth()))[1], plans);
});

test("an alert is saved on captured text only by a caller with the access", async () => {
  optIn(true);
  const alert = (text: string) => ({
    action: "create",
    alert: {
      name: "Results",
      query: sql(text),
      operator: "above",
      threshold: 1,
      windowMinutes: 60,
    },
  });
  const captured = alert(`select count_if(${RESULT} like 'syn%') from events`);
  assertRefused(await ask("change_alert", captured, WRITE_KEY), "change_alert");
  assert.ok((await ask("change_alert", captured, personAuth())).ok);
  for (const text of [
    "select count_if(attributes['error.type'] = 'timeout') from events",
    "select count(*) from traces where properties['release'] = '1.0.0'",
    "select count(*) from traces where properties['app.plan'] = 'pro'",
  ])
    assert.ok((await ask("change_alert", alert(text), WRITE_KEY)).ok, text);
});

test("the other kinds of query follow the access of an API key, also in a stored widget", async () => {
  const metric = {
    version: 1,
    kind: "metric",
    measures: [{ measure: "trace_count", aggregation: "count" }],
  };
  const captured = {
    funnel: {
      version: 1,
      kind: "funnel",
      steps: [
        {
          name: "Asked",
          condition: {
            type: "attribute",
            path: "attributes.user_prompt",
            op: "contains",
            value: "x",
          },
        },
        { name: "No error", condition: { type: "no_error" } },
      ],
    },
    "grouped funnel": {
      version: 1,
      kind: "funnel",
      groupBy: "session",
      steps: [
        { name: "Asked", condition: { type: "attribute", path: "attributes.x", op: "exists" } },
        { name: "No error", condition: { type: "no_error" } },
      ],
    },
    intents: { version: 1, kind: "step_flow", node: "tool", start: "intent" },
    clusters: { version: 1, kind: "clusters", view: "asks", clusters: [SECRET] },
  };
  optIn(true);
  for (const [name, query] of Object.entries(captured)) {
    assertRefused(await ask("query_monitoring", { query }, READ_KEY), name);
    for (const auth of [CONTENT_KEY, personAuth()]) {
      const read = await ask("query_monitoring", { query }, auth);
      assert.ok(read.ok, `${name}: ${JSON.stringify(read)}`);
    }
  }
  assert.ok((await ask("query_monitoring", { query: metric }, READ_KEY)).ok);

  const layout = { x: 0, y: 0, w: 6, h: 6 };
  const { dashboardId } = await m.data<{ dashboardId: string }>("import_dashboard", {
    document: {
      type: "ratel.dashboard",
      version: 1,
      name: "Kinds",
      widgets: [
        { title: "Intents", chart: "clusters", query: captured.clusters, layout },
        { title: "Traces", chart: "number", query: metric, layout: { ...layout, x: 6 } },
      ],
    },
  });
  const read = await ask("get_dashboard", { dashboardId }, READ_KEY);
  assert.ok(read.ok, JSON.stringify(read));
  assert.doesNotMatch(JSON.stringify(read), new RegExp(SECRET));
  const [clusters, traces] = (read.data as { widgets: { summary: string }[] }).widgets;
  assert.match(clusters?.summary ?? "", /content:read/);
  assert.match(traces?.summary ?? "", /1/);
  assert.match(
    JSON.stringify(await ask("get_dashboard", { dashboardId }, personAuth())),
    new RegExp(SECRET),
  );

  // The project's agent keeps the kinds that are not RQL text, whatever the setting says.
  optIn(false);
  for (const [name, query] of Object.entries(captured))
    assert.ok((await ask("query_monitoring", { query }, AGENT)).ok, name);
  assertRefused(
    await ask("query_monitoring", { query: captured.funnel }, CONTENT_KEY),
    "opt-in off",
  );
});

test("an error type reads as a code with no content access, in each clause", async () => {
  optIn(true);
  const at = new Date(NOW.getTime() - 3_600_000);
  await seedSpans([
    {
      id: randomUUID(),
      projectId: PROJECT,
      traceId: TRACE,
      spanId: "2".padStart(16, "0"),
      name: "step",
      kind: 1,
      spanClass: "other",
      startedAt: at,
      endedAt: at,
      durationMs: 1,
      statusCode: 2,
      attributes: { "error.type": SECRET_ERROR, "exception.type": SECRET_ERROR },
    },
  ]);
  const run = async (query: string, auth: McpAuthContext) =>
    rows(await ask("run_rql", { text: query }, auth));
  const type = "attributes['error.type']";
  const list = `select ${type} as type from events where ${type} is not null order by type`;
  const nested = `select t.type as type from (select ${type} as type from events) as t where t.type is not null order by type`;
  const grouped = `select ${type} as type, count(*) as n from events where ${type} is not null group by ${type} order by type`;
  for (const [text, more] of [
    [list, []],
    [nested, []],
    [grouped, [1]],
  ] as const) {
    assert.deepEqual(await run(text, READ_KEY), [
      [WITHHELD_VALUE, ...more],
      ["timeout", ...more],
    ]);
    assert.deepEqual(await run(text, personAuth()), [
      [SECRET_ERROR, ...more],
      ["timeout", ...more],
    ]);
  }
  for (const where of [
    `${type} = '${SECRET_ERROR}'`,
    `${type} like '%${SECRET}%'`,
    `${type} >= 'Fa' and ${type} < 'Fb'`,
  ]) {
    const count = `select count(*) as n from events where ${where}`;
    assert.deepEqual(await run(count, READ_KEY), [[0]], where);
    assert.deepEqual(await run(count, personAuth()), [[1]], where);
  }
  // A filter on this key needs an index, so only a select reads it.
  const other = "select attributes['exception.type'] as type from events where name = 'step'";
  assert.deepEqual(await run(other, READ_KEY), [[WITHHELD_VALUE]]);
  assert.deepEqual(await run(other, personAuth()), [[SECRET_ERROR]]);
});
