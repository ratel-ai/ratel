import { createHash } from "node:crypto";
import { CLICKHOUSE_RQL_SETTINGS } from "../domain/dialect/clickhouse";
import { RQL_LIMITS } from "../domain/limits";

/**
 * Wall 2 of RQL on ClickHouse: what the database itself allows the user of RQL, as the role
 * `ratel_rql` does on Postgres. The statements are made here, not in a migration file, because
 * the project key comes from the password of the user, which is a setting of the deployment;
 * they are safe to run on each migrate, and a new password takes effect on the next one.
 *
 * - A role that can SELECT the views of the RQL database and the telemetry tables they read, and
 *   nothing else (no INSERT, no ALTER, no other database).
 * - A row policy on each of those tables, for that role: a row is seen when its `project_id` is the
 *   setting `SQL_rql_project_id` and the setting `SQL_rql_project_key` is the key of that project.
 *   A query without the setting fails (`UNKNOWN_SETTING`). The key stops a query that sets the
 *   project in its own SETTINGS clause: it cannot write the key of another project without the
 *   secret, which only the policy (that the user cannot read) and the executor hold. The key test
 *   reads settings only, so ClickHouse computes it once per query, never per row.
 * - A settings profile for that role: read-only (`readonly = 1`), with the timeout, the result
 *   cap and `CLICKHOUSE_RQL_SETTINGS` fixed; only the two settings above can change.
 * - The user, with that role as its only grant and that password.
 */

/** The telemetry tables the views of RQL read. */
export const RQL_CLICKHOUSE_TABLES = [
  "spans",
  "traces",
  "scores",
  "scorers",
  "model_calls",
  "tool_calls",
  "trace_tasks",
] as const;

/** The custom settings the executor sends with each query (the server allows the `SQL_` prefix). */
export const RQL_PROJECT_SETTING = "SQL_rql_project_id";
export const RQL_PROJECT_KEY_SETTING = "SQL_rql_project_key";

/** The result cap of the profile: far above what the executor reads before it stops. */
export const RQL_CLICKHOUSE_MAX_RESULT_BYTES = 64 * RQL_LIMITS.maxResultBytes;

export interface RqlAccessNames {
  /** The database of the views (`rql`). */
  rqlDatabase: string;
  /** The database of the telemetry tables. */
  telemetryDatabase: string;
  /** The user of RQL; the role, the profile and the policies are named after it. */
  user: string;
}

/** The secret of the project keys: from the password, never the password itself. */
function keySecret(password: string): string {
  return createHash("sha256").update(`ratel-rql-project-key:${password}`).digest("hex");
}

/** The key of a project, as the row policy computes it from `SQL_rql_project_id`. */
export function rqlProjectKey(password: string, projectId: string): string {
  return createHash("sha256")
    .update(`${keySecret(password)}:${projectId}`)
    .digest("hex");
}

/** A name in backquotes. */
function name(value: string): string {
  return `\`${value.replaceAll("\\", "\\\\").replaceAll("`", "\\`")}\``;
}

/** A text literal. */
function text(value: string): string {
  return `'${value.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}

/**
 * The statements that set up the access of the user of RQL, in order, each safe to run again.
 * `{on_cluster}` follows each name, as in a migration file.
 */
export function rqlAccessStatements(names: RqlAccessNames, password: string): string[] {
  const role = name(`${names.user}_reader`);
  const profile = name(`${names.user}_profile`);
  const policy = name(`${names.user}_project`);
  const user = name(names.user);
  const tables = RQL_CLICKHOUSE_TABLES.map(
    (table) => `${name(names.telemetryDatabase)}.${name(table)}`,
  );
  const project = `getSetting(${text(RQL_PROJECT_SETTING)})`;
  const key = `lower(hex(SHA256(concat(${text(`${keySecret(password)}:`)}, ${project}))))`;
  const fixed = Object.entries({
    readonly: 1,
    max_execution_time: RQL_LIMITS.timeoutMs / 1000,
    max_result_bytes: RQL_CLICKHOUSE_MAX_RESULT_BYTES,
    ...CLICKHOUSE_RQL_SETTINGS,
  }).map(([setting, value]) => `${setting} = ${value}`);
  return [
    `CREATE ROLE IF NOT EXISTS ${role} {on_cluster}`,
    `REVOKE {on_cluster} ALL ON *.* FROM ${role}`,
    `GRANT {on_cluster} SELECT ON ${name(names.rqlDatabase)}.* TO ${role}`,
    ...tables.map((table) => `GRANT {on_cluster} SELECT ON ${table} TO ${role}`),
    ...tables.map(
      (table) =>
        `CREATE ROW POLICY OR REPLACE ${policy} {on_cluster} ON ${table} USING project_id = ${project} AND ${key} = getSetting(${text(RQL_PROJECT_KEY_SETTING)}) TO ${role}`,
    ),
    `CREATE SETTINGS PROFILE OR REPLACE ${profile} {on_cluster} SETTINGS ${[
      ...fixed,
      `${RQL_PROJECT_SETTING} CHANGEABLE_IN_READONLY`,
      `${RQL_PROJECT_KEY_SETTING} CHANGEABLE_IN_READONLY`,
    ].join(", ")} TO ${role}`,
    `CREATE USER IF NOT EXISTS ${user} {on_cluster} IDENTIFIED WITH sha256_password BY ${text(password)}`,
    `ALTER USER ${user} {on_cluster} IDENTIFIED WITH sha256_password BY ${text(password)}`,
    `REVOKE {on_cluster} ALL ON *.* FROM ${user}`,
    `GRANT {on_cluster} ${role} TO ${user}`,
    `ALTER USER ${user} {on_cluster} DEFAULT ROLE ${role}`,
  ];
}
