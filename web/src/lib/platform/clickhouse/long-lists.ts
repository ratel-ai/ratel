import type { ClickHouseClient } from "@clickhouse/client";

type Statement = {
  query: string;
  query_params?: Record<string, unknown>;
  clickhouse_settings?: Record<string, unknown>;
};

/**
 * The longest list that stays a query parameter, in bytes of its JSON. A parameter travels in the
 * request URL, where ClickHouse takes at most 128 KB for one (`http_max_field_value_size`: "Field
 * value too long") and 1 MB for all. The URL encoding makes a byte three at most.
 */
const LONGEST_PARAM_BYTES = 40_000;

/**
 * The statement with its long lists of strings in the text, which travels in the request body, in
 * place of `{name:Array(String)}`. `max_query_size` grows with it. A statement without one is
 * unchanged.
 */
export function longListsInBody<T extends Statement>(statement: T): T {
  const params = { ...statement.query_params };
  let { query } = statement;
  for (const [name, value] of Object.entries(params)) {
    if (!isStringList(value)) continue;
    const json = JSON.stringify(value);
    if (Buffer.byteLength(json) <= LONGEST_PARAM_BYTES) continue;
    const placeholder = `{${name}:Array(String)}`;
    if (!query.includes(placeholder)) continue;
    const list = `[${value.map(textLiteral).join(",")}]`;
    query = query.replaceAll(placeholder, () => list);
    delete params[name];
  }
  if (query === statement.query) return statement;
  return {
    ...statement,
    query,
    query_params: params,
    clickhouse_settings: {
      ...statement.clickhouse_settings,
      max_query_size: String(Buffer.byteLength(query) + 1_024),
    },
  };
}

/**
 * The text as a ClickHouse literal. Each byte other than a letter, a digit or one of `_ : . -` is
 * written as `\xHH`, so no character of a caller's value is ever read as SQL.
 */
function textLiteral(value: string): string {
  if (/^[A-Za-z0-9_:.-]*$/.test(value)) return `'${value}'`;
  const text = value.replace(/[^A-Za-z0-9_:.-]+/g, (part) =>
    Buffer.from(part).reduce((out, byte) => `${out}\\x${byte.toString(16).padStart(2, "0")}`, ""),
  );
  return `'${text}'`;
}

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** The client, with the long lists of each `query` and `command` in the request body. */
export function withLongLists(client: ClickHouseClient): ClickHouseClient {
  const query = client.query.bind(client);
  const command = client.command.bind(client);
  client.query = ((statement) => query(longListsInBody(statement))) as typeof client.query;
  client.command = (statement) => command(longListsInBody(statement));
  return client;
}
