import type { ClickHouseClient } from "@clickhouse/client";
import { type ChSql, ch, chRows, fromChDateTime, raw } from "@/lib/platform/clickhouse/read-sql";
import { USABLE_VERSION_SQL } from "./links/release-tags";

/**
 * The trace reads of the repository views on ClickHouse (ADR-0025, stage 5), for `links/store.ts`,
 * `builder/adapters/drizzle.ts`, `simulators/adapters/drizzle-store.ts`, `code-agents/service.ts`,
 * `releases/store.ts` and `status/counts.ts`. The repository tables (`trace_commits`, links,
 * events) stay in Postgres, so a read that needs them reads its trace ids here and filters them
 * there (`pageThrough`).
 */

/** `attributes ->> key`: the text of a value, null when the key is missing or holds JSON null. */
export function chText(key: string): ChSql {
  return ch`if(NOT mapContains(attributes, ${key})
    OR (attributes[${key}] = 'null' AND JSONType(attributes_json, ${key}) = 'Null'),
    NULL, attributes[${key}])`;
}

/** `attributes ? key`. */
export function chHas(key: string): ChSql {
  return ch`mapContains(attributes, ${key})`;
}

/** `attributes -> key` as raw JSON text; '' when the key is missing (`parseJsonAttr`). */
export function chJson(key: string): ChSql {
  return ch`JSONExtractRaw(attributes_json, ${key})`;
}

/** A value of {@link chJson} as Postgres' `->` gives it: null when missing. */
export function parseJsonAttr(text: string): unknown {
  return text === "" ? null : JSON.parse(text);
}

/** `text ~* USABLE_VERSION_SQL` (the pattern is RE2 too). */
function usableVersion(text: ChSql): ChSql {
  return ch`match(${text}, ${`(?i)${USABLE_VERSION_SQL}`})`;
}

/** A span's order in its trace: the root first, then by start (`argMin` key). */
const ROOT_FIRST = raw("(isNotNull(parent_span_id), started_at)");

const COMMIT_ATTRIBUTE = "vcs.ref.head.revision";
const VERSION_ATTRIBUTE = "service.version";
const NAMESPACE_ATTRIBUTE = "service.namespace";
const VERSION = ch`trimBoth(attributes[${VERSION_ATTRIBUTE}])`;

/** The traces of a project changed since `since`. */
function changedTraces(projectId: string, since: Date): ChSql {
  return ch`SELECT trace_id FROM traces FINAL
    WHERE project_id = ${projectId} AND updated_at >= ${since}`;
}

/** The spans of the project with a usable `service.version`. */
function versionedSpans(projectId: string, since: Date): ChSql {
  return ch`project_id = ${projectId} AND trace_id IN (${changedTraces(projectId, since)})
    AND ${chHas(VERSION_ATTRIBUTE)} AND ${usableVersion(VERSION)}`;
}

/**
 * Reads pages of `fetch` (in its order) and keeps what `keep` keeps, until `limit` rows are kept
 * or the pages end: a LIMIT that applies after a filter of another store.
 */
export async function pageThrough<T>(
  fetch: (offset: number, size: number) => Promise<T[]>,
  keep: (rows: T[]) => Promise<T[]>,
  limit: number,
): Promise<T[]> {
  if (limit <= 0) return [];
  const size = Math.max(limit, 200);
  const kept: T[] = [];
  for (let offset = 0; kept.length < limit; offset += size) {
    const rows = await fetch(offset, size);
    if (rows.length > 0) kept.push(...(await keep(rows)));
    if (rows.length < size) break;
  }
  return kept.slice(0, limit);
}

/** Changed traces whose first span with a commit names a sha: `{ traceId, commit }`, oldest first. */
export function chPendingTraces(
  client: ClickHouseClient,
  projectId: string,
  since: Date,
  offset: number,
  size: number,
): Promise<{ traceId: string; commit: string }[]> {
  return chRows(
    client,
    ch`SELECT t.trace_id AS traceId, c.commit AS commit
      FROM (SELECT trace_id, updated_at FROM traces FINAL
        WHERE project_id = ${projectId} AND updated_at >= ${since}) AS t
      INNER JOIN (
        SELECT trace_id, argMin(attributes[${COMMIT_ATTRIBUTE}], ${ROOT_FIRST}) AS commit
        FROM spans FINAL
        WHERE project_id = ${projectId} AND trace_id IN (${changedTraces(projectId, since)})
          AND ${chHas(COMMIT_ATTRIBUTE)}
        GROUP BY trace_id
      ) AS c ON c.trace_id = t.trace_id
      WHERE match(c.commit, '(?i)^[0-9a-f]{7,40}$')
      ORDER BY t.updated_at, t.trace_id
      LIMIT ${raw(String(size))} OFFSET ${raw(String(offset))}`,
  );
}

export type ChVersionedTrace = {
  traceId: string;
  agents: string[];
  version: string;
  service: string | null;
  namespace: string | null;
};

/** Changed traces with a usable `service.version` (root span first), newest first. */
export function chVersionedTraces(
  client: ClickHouseClient,
  projectId: string,
  since: Date,
  offset: number,
  size: number,
): Promise<ChVersionedTrace[]> {
  return chRows(
    client,
    ch`SELECT t.trace_id AS traceId, t.agents AS agents, tupleElement(v.release, 1) AS version,
        tupleElement(v.release, 2) AS service, tupleElement(v.release, 3) AS namespace
      FROM (SELECT trace_id, agents, updated_at FROM traces FINAL
        WHERE project_id = ${projectId} AND updated_at >= ${since}) AS t
      INNER JOIN (
        SELECT trace_id,
          argMin(tuple(${VERSION}, service_name, ${chText(NAMESPACE_ATTRIBUTE)}), ${ROOT_FIRST}) AS release
        FROM spans FINAL WHERE ${versionedSpans(projectId, since)}
        GROUP BY trace_id
      ) AS v ON v.trace_id = t.trace_id
      ORDER BY t.updated_at DESC, t.trace_id
      LIMIT ${raw(String(size))} OFFSET ${raw(String(offset))}`,
  );
}

export type ChUnattributedTrace = {
  traceId: string;
  /** ClickHouse `DateTime64(6)` text, UTC. */
  started: string;
  environment: string | null;
  agents: string[];
};

/** Changed traces of one of `agentKeys` with no usable `service.version`, oldest first. */
export function chUnversionedTraces(
  client: ClickHouseClient,
  projectId: string,
  since: Date,
  agentKeys: readonly string[],
  offset: number,
  size: number,
): Promise<ChUnattributedTrace[]> {
  return chRows(
    client,
    ch`SELECT trace_id AS traceId, toString(started_at) AS started, environment, agents
      FROM traces FINAL
      WHERE project_id = ${projectId} AND updated_at >= ${since}
        AND hasAny(agents, ${[...agentKeys]})
        AND trace_id NOT IN (SELECT trace_id FROM spans FINAL WHERE ${versionedSpans(projectId, since)})
      ORDER BY updated_at, trace_id
      LIMIT ${raw(String(size))} OFFSET ${raw(String(offset))}`,
  );
}

export type ChAgentKeyProfile = {
  agentKey: string;
  models: string[];
  tools: string[];
  prompts: string[];
  scopes: string[];
  providers: string[];
  callers: string[];
};

/** The agent keys of the spans since `since`, most spans first, with what their spans name. */
export function chAgentKeyProfiles(
  client: ClickHouseClient,
  projectId: string,
  since: Date,
  promptSince: Date,
  limit: number,
): Promise<ChAgentKeyProfile[]> {
  const prompt = "gen_ai.system_instructions";
  return chRows(
    client,
    ch`SELECT agent_key AS agentKey,
        arraySort(groupUniqArray(model)) AS models,
        arraySort(groupUniqArray(${chText("gen_ai.tool.name")})) AS tools,
        arraySort(groupUniqArrayIf(leftUTF8(${chText(prompt)}, 4000), started_at >= ${promptSince})) AS prompts,
        arraySort(groupUniqArray(scope_name)) AS scopes,
        arraySort(groupUniqArray(provider_name)) AS providers,
        arraySort(groupUniqArray(caller_agent_key)) AS callers
      FROM spans FINAL
      WHERE project_id = ${projectId} AND agent_key IS NOT NULL AND started_at >= ${since}
      GROUP BY agent_key
      ORDER BY count() DESC, agent_key
      LIMIT ${raw(String(limit))}`,
  );
}

/** The agent keys of the spans since `since`, most spans first, with the keys they run under. */
export function chKeyRelations(
  client: ClickHouseClient,
  projectId: string,
  since: Date,
  limit: number,
): Promise<{ agentKey: string; callers: string[] }[]> {
  return chRows(
    client,
    ch`SELECT agent_key AS agentKey, arraySort(groupUniqArray(caller_agent_key)) AS callers
      FROM spans FINAL
      WHERE project_id = ${projectId} AND agent_key IS NOT NULL AND started_at >= ${since}
      GROUP BY agent_key
      ORDER BY count() DESC, agent_key
      LIMIT ${raw(String(limit))}`,
  );
}

/** The agent keys of the spans since `since`, most spans first. */
export async function chAgentKeys(
  client: ClickHouseClient,
  projectId: string,
  since: Date,
  limit: number,
): Promise<string[]> {
  const rows = await chRows<{ agentKey: string }>(
    client,
    ch`SELECT agent_key AS agentKey FROM spans FINAL
      WHERE project_id = ${projectId} AND agent_key IS NOT NULL AND started_at >= ${since}
      GROUP BY agent_key
      ORDER BY count() DESC, agent_key
      LIMIT ${raw(String(limit))}`,
  );
  return rows.map((row) => row.agentKey);
}

/** The traces with a span of an MCP server since `since`: a filter on the sorting key, no `FINAL`. */
function providedTraces(projectId: string, since: Date): ChSql {
  return ch`SELECT trace_id FROM spans
    WHERE project_id = ${projectId} AND mcp_server IS NOT NULL AND started_at >= ${since}`;
}

/**
 * The MCP servers of the traces that report their own calls (role `provided`) since `since`, most
 * calls first, with the tools they answered: the names without a `<server>__` prefix.
 */
export function chProvidedServers(
  client: ClickHouseClient,
  projectId: string,
  since: Date,
  limits: { servers: number; tools: number },
): Promise<{ serverKey: string; tools: string[] }[]> {
  return chRows(
    client,
    ch`SELECT serverKey,
        arraySort(groupUniqArrayIf(${raw(String(limits.tools))})(tool, tool != '')) AS tools
      FROM (
        SELECT assumeNotNull(mcp_server) AS serverKey,
          trimBoth(multiIf(mapContains(attributes, 'gen_ai.tool.name'), attributes['gen_ai.tool.name'],
            match(name, '^tools/call '), substringUTF8(name, 12), '')) AS called,
          multiIf(
            startsWith(called, concat('mcp__', serverKey, '__')), substringUTF8(called, lengthUTF8(serverKey) + 8),
            startsWith(called, concat(serverKey, '__')), substringUTF8(called, lengthUTF8(serverKey) + 3),
            called) AS tool
        FROM spans FINAL
        WHERE project_id = ${projectId} AND mcp_server IS NOT NULL AND mcp_role = 'provided'
          AND started_at >= ${since} AND trace_id IN (${providedTraces(projectId, since)})
      )
      GROUP BY serverKey
      ORDER BY count() DESC, serverKey
      LIMIT ${raw(String(limits.servers))}`,
  );
}

/** The keys of {@link chProvidedServers} alone, most calls first: it reads no attributes. */
export async function chProvidedServerKeys(
  client: ClickHouseClient,
  projectId: string,
  since: Date,
  limit: number,
): Promise<string[]> {
  const rows = await chRows<{ serverKey: string }>(
    client,
    ch`SELECT assumeNotNull(mcp_server) AS serverKey FROM spans FINAL
      WHERE project_id = ${projectId} AND mcp_server IS NOT NULL AND mcp_role = 'provided'
        AND started_at >= ${since} AND trace_id IN (${providedTraces(projectId, since)})
      GROUP BY serverKey
      ORDER BY count() DESC, serverKey
      LIMIT ${raw(String(limit))}`,
  );
  return rows.map((row) => row.serverKey);
}

/** The number of traces of an agent key since `since`. */
export async function chAgentTraceCount(
  client: ClickHouseClient,
  projectId: string,
  agentKey: string,
  since: Date,
): Promise<number> {
  const [row] = await chRows<{ n: number }>(
    client,
    ch`SELECT uniqExact(trace_id) AS n FROM spans FINAL
      WHERE project_id = ${projectId} AND agent_key = ${agentKey} AND started_at >= ${since}`,
  );
  return Number(row?.n ?? 0);
}

/** The newest traces of an agent key since `since`, by their last span. */
export async function chAgentTraceIds(
  client: ClickHouseClient,
  projectId: string,
  agentKey: string,
  since: Date,
  limit: number,
): Promise<string[]> {
  const rows = await chRows<{ traceId: string }>(
    client,
    ch`SELECT trace_id AS traceId FROM spans FINAL
      WHERE project_id = ${projectId} AND agent_key = ${agentKey} AND started_at >= ${since}
      GROUP BY trace_id
      ORDER BY max(started_at) DESC, trace_id
      LIMIT ${raw(String(limit))}`,
  );
  return rows.map((row) => row.traceId);
}

/** The spans of traces, in start order: the tool and the messages of each, as replay cases read them. */
export async function chCaseSpans(
  client: ClickHouseClient,
  projectId: string,
  traceIds: readonly string[],
): Promise<
  {
    traceId: string;
    tool: string | null;
    args: unknown;
    result: unknown;
    input: unknown;
    output: unknown;
  }[]
> {
  const rows = await chRows<{
    traceId: string;
    tool: string | null;
    args: string;
    result: string;
    input: string;
    output: string;
  }>(
    client,
    ch`SELECT trace_id AS traceId, ${chText("gen_ai.tool.name")} AS tool,
        ${chJson("gen_ai.tool.call.arguments")} AS args,
        ${chJson("gen_ai.tool.call.result")} AS result,
        ${chJson("gen_ai.input.messages")} AS input,
        ${chJson("gen_ai.output.messages")} AS output
      FROM spans FINAL
      WHERE project_id = ${projectId} AND trace_id IN ${[...traceIds]}
      ORDER BY started_at, span_id`,
  );
  return rows.map((row) => ({
    traceId: row.traceId,
    tool: row.tool,
    args: parseJsonAttr(row.args),
    result: parseJsonAttr(row.result),
    input: parseJsonAttr(row.input),
    output: parseJsonAttr(row.output),
  }));
}

/** The tool calls with a result of an agent key since `since`, oldest first. */
export async function chToolCalls(
  client: ClickHouseClient,
  projectId: string,
  agentKey: string,
  since: Date,
  limit: number,
): Promise<
  { traceId: string; spanId: string; tool: string; args: unknown; result: unknown; seenAt: Date }[]
> {
  const tool = chText("gen_ai.tool.name");
  const rows = await chRows<{
    traceId: string;
    spanId: string;
    tool: string;
    args: string;
    result: string;
    seen: string;
  }>(
    client,
    ch`SELECT trace_id AS traceId, span_id AS spanId, ${tool} AS tool,
        ${chJson("gen_ai.tool.call.arguments")} AS args,
        ${chJson("gen_ai.tool.call.result")} AS result,
        toString(started_at) AS seen
      FROM spans FINAL
      WHERE project_id = ${projectId} AND agent_key = ${agentKey} AND started_at >= ${since}
        AND ${tool} IS NOT NULL AND ${chHas("gen_ai.tool.call.result")}
      ORDER BY started_at, trace_id, span_id
      LIMIT ${raw(String(limit))}`,
  );
  return rows.map(({ seen, args, result, ...row }) => ({
    ...row,
    args: parseJsonAttr(args),
    result: parseJsonAttr(result),
    seenAt: fromChDateTime(seen),
  }));
}

export type ChReleaseRow = {
  release: string;
  first: string;
  last: string;
  traces: number;
  errors: number;
  cost_usd: number;
};

/** The newest `maxTraces` traces of the window with a `release` property: its releases, newest first. */
export function chReleases(
  client: ClickHouseClient,
  projectId: string,
  since: Date,
  until: Date,
  maxTraces: number,
  maxReleases: number,
): Promise<ChReleaseRow[]> {
  return chRows(
    client,
    ch`SELECT release, toString(min(started_at)) AS first, toString(max(started_at)) AS last,
        count() AS traces, countIf(has_error) AS errors, toFloat64(sum(cost_usd)) AS cost_usd
      FROM (${recentReleaseTraces(projectId, since, until, maxTraces)})
      GROUP BY release
      ORDER BY min(started_at) DESC
      LIMIT ${raw(String(maxReleases))}`,
  );
}

/** The traces of `releases` among the same newest traces: id, release and start. */
export async function chReleaseTraces(
  client: ClickHouseClient,
  projectId: string,
  since: Date,
  until: Date,
  maxTraces: number,
  releases: readonly string[],
): Promise<{ traceId: string; release: string; startedAt: Date }[]> {
  if (releases.length === 0) return [];
  const rows = await chRows<{ traceId: string; release: string; started: string }>(
    client,
    ch`SELECT trace_id AS traceId, release, toString(started_at) AS started
      FROM (${recentReleaseTraces(projectId, since, until, maxTraces)})
      WHERE release IN ${[...releases]}`,
  );
  return rows.map(({ started, ...row }) => ({ ...row, startedAt: fromChDateTime(started) }));
}

function recentReleaseTraces(
  projectId: string,
  since: Date,
  until: Date,
  maxTraces: number,
): ChSql {
  return ch`SELECT trace_id, started_at, has_error, cost_usd, properties['release'] AS release
    FROM traces FINAL
    WHERE project_id = ${projectId} AND started_at >= ${since} AND started_at <= ${until}
      AND trimBoth(properties['release']) != ''
    ORDER BY started_at DESC
    LIMIT ${raw(String(maxTraces))}`;
}

/** The traces of one of `agentKeys` since `since`, newest first: a page of ids. */
export async function chTracesOfKeys(
  client: ClickHouseClient,
  projectId: string,
  agentKeys: readonly string[],
  since: Date,
  offset: number,
  size: number,
): Promise<{ traceId: string }[]> {
  return chRows(
    client,
    ch`SELECT trace_id AS traceId FROM traces FINAL
      WHERE project_id = ${projectId} AND started_at >= ${since} AND hasAny(agents, ${[...agentKeys]})
      ORDER BY started_at DESC, trace_id
      LIMIT ${raw(String(size))} OFFSET ${raw(String(offset))}`,
  );
}

/** The `service.version` of a trace's first span that has one, the root first; null with none. */
export async function chTraceVersion(
  client: ClickHouseClient,
  projectId: string,
  traceId: string,
): Promise<string | null> {
  const [row] = await chRows<{ version: string }>(
    client,
    ch`SELECT argMin(attributes[${VERSION_ATTRIBUTE}], ${ROOT_FIRST}) AS version
      FROM spans FINAL
      WHERE project_id = ${projectId} AND trace_id = ${traceId} AND ${chHas(VERSION_ATTRIBUTE)}
      GROUP BY trace_id`,
  );
  return row ? row.version : null;
}
