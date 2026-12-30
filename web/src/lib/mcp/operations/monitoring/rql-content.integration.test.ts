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
import { alertWriteOperations } from "./alerts";
import { dashboardReadOperations, dashboardWriteOperations } from "./dashboards";
import { rqlOperations } from "./rql";
import {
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

const SECRET = "synthetic-captured-text";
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
  await seedSpans([
    {
      id: randomUUID(),
      projectId: PROJECT,
      traceId: "a".repeat(32),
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
      },
    },
  ]);
});
after(() => m.client.close());

/** The project's content reading, as Settings stores it. */
async function optIn(on: boolean) {
  await m.client.exec(
    `insert into session_replay_settings (project_id, read_content) values ('${PROJECT}', ${on})
     on conflict (project_id) do update set read_content = ${on}`,
  );
}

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
  await optIn(true);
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
    "select attributes['app.plan'] from events",
  ])
    assertRefused(await ask("run_rql", { text }, READ_KEY), text);
});

test("a key with no content permission still reads the keys that hold no captured text", async () => {
  await optIn(true);
  const text =
    "select attributes['gen_ai.tool.name'] as tool, attributes['error.type'] as error from events";
  assert.deepEqual(rows(await ask("run_rql", { text }, READ_KEY)), [["lookup", "timeout"]]);
});

test("a member, a content key and the project's agent read captured text as the opt-in says", async () => {
  const text = `select ${RESULT} as result from events where ${ARGUMENTS} = '${SECRET}'`;
  await optIn(true);
  for (const auth of [personAuth(), CONTENT_KEY, AGENT])
    assert.deepEqual(rows(await ask("run_rql", { text }, auth)), [[SECRET]], auth.kind);
  await optIn(false);
  assert.deepEqual(rows(await ask("run_rql", { text }, personAuth())), [[SECRET]]);
  for (const auth of [CONTENT_KEY, AGENT])
    assertRefused(await ask("run_rql", { text }, auth), auth.kind);
});

test("query_monitoring and get_dashboard follow the caller too", async () => {
  await optIn(true);
  const query = {
    version: 1 as const,
    kind: "sql" as const,
    text: `select ${RESULT} as result from events`,
    rqlVersion: RQL_VERSION,
  };
  const monitor = (auth: McpAuthContext) => ask("query_monitoring", { query }, auth);
  assertRefused(await monitor(READ_KEY), "query_monitoring");
  assert.match(JSON.stringify(await monitor(personAuth())), new RegExp(SECRET));

  const { dashboardId } = await m.data<{ dashboardId: string }>("import_dashboard", {
    document: {
      type: "ratel.dashboard",
      version: 1,
      name: "Results",
      widgets: [{ title: "Results", chart: "table", query, layout: { x: 0, y: 0, w: 6, h: 6 } }],
    },
  });
  const read = (auth: McpAuthContext) => ask("get_dashboard", { dashboardId }, auth);
  assert.doesNotMatch(JSON.stringify(await read(READ_KEY)), new RegExp(SECRET));
  assert.match(JSON.stringify(await read(READ_KEY)), /content:read/);
  const shown = await read(personAuth());
  assert.ok(shown.ok);
  assert.doesNotMatch(JSON.stringify(shown), /content:read/);
});

test("an alert on captured text is saved only by a caller with the access", async () => {
  await optIn(true);
  const alert = (text: string) => ({
    action: "create",
    alert: {
      name: "Results",
      query: { version: 1, kind: "sql", text, rqlVersion: RQL_VERSION },
      operator: "above",
      threshold: 1,
      windowMinutes: 60,
    },
  });
  const captured = alert(`select count_if(${RESULT} like 'syn%') from events`);
  const refused = await ask("change_alert", captured, WRITE_KEY);
  assert.ok(!refused.ok);
  assert.match(refused.message, /content:read/);
  assert.ok((await ask("change_alert", captured, personAuth())).ok);
  const plain = alert("select count_if(attributes['error.type'] = 'timeout') from events");
  assert.ok((await ask("change_alert", plain, WRITE_KEY)).ok);
});

test("the filter of a query on a trace property follows the caller", async () => {
  await optIn(true);
  await m.client.exec(
    `insert into trace_property_keys (project_id, name, state, source, seen_count)
     values ('${PROJECT}', 'app.plan', 'indexed', 'user', 1)`,
  );
  const params = {
    query: {
      version: 1,
      kind: "sql",
      text: "select count(*) as n from events",
      rqlVersion: RQL_VERSION,
    },
    filters: { properties: { "app.plan": ["pro"] } },
  };
  assertRefused(await ask("query_monitoring", params, READ_KEY), "filters.properties");
  assert.ok((await ask("query_monitoring", params, personAuth())).ok);
});
