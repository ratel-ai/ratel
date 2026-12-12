import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "./tables";

/**
 * Tests of a read's plan on a test PGlite: the statements a read sends, and the rows that the
 * scans of each one read. A test of a project that the planner's statistics do not know loads
 * another project, runs `vacuum analyze`, then loads its project, and bounds the rows per statement.
 */

export interface RecordedStatement {
  sql: string;
  params: unknown[];
}

interface PlanNode {
  "Node Type": string;
  "Actual Rows": number;
  "Actual Loops": number;
  "Rows Removed by Filter"?: number;
  Plans?: PlanNode[];
}

/** Runs `read` on a drizzle over the same client, and returns the statements it sent. */
export async function recordStatements<Db, T>(
  on: Db,
  read: (db: Db) => Promise<T>,
): Promise<{ result: T; statements: RecordedStatement[] }> {
  const statements: RecordedStatement[] = [];
  const client = (on as unknown as { $client: PGlite }).$client;
  const logged = drizzle(client, {
    schema,
    logger: { logQuery: (text, params) => statements.push({ sql: text, params }) },
  }) as unknown as Db;
  return { result: await read(logged), statements };
}

/** The rows that the scans of a statement read, over all of their loops. */
export async function rowsScanned(
  on: PGlite,
  { sql: text, params }: RecordedStatement,
): Promise<number> {
  const { rows } = await on.query<{ "QUERY PLAN": { Plan: PlanNode }[] }>(
    `explain (analyze, format json) ${text}`,
    params as never[],
  );
  const walk = (node: PlanNode): number =>
    (node["Node Type"].includes("Scan") && node["Node Type"] !== "Subquery Scan"
      ? (node["Actual Rows"] + (node["Rows Removed by Filter"] ?? 0)) * node["Actual Loops"]
      : 0) + (node.Plans ?? []).reduce((total, child) => total + walk(child), 0);
  return walk(rows[0]["QUERY PLAN"][0].Plan);
}
