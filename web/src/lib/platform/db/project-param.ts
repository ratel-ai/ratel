import { type SQL, sql } from "drizzle-orm";

/**
 * A project id that the planner cannot look up in its statistics.
 *
 * Given as a value, the planner reads the id's share of the table from the statistics of the last
 * ANALYZE. A project that ANALYZE did not see yet (a new project, or one that grew fast since) then
 * reads as one row. The planner scans the whole project where a few keys were given (a page of
 * traces, sessions or spans), or repeats such a scan once per row of a join: seconds to minutes on
 * a project of 40,000 runs.
 *
 * Given as a sub-select, the id is a parameter. The planner expects the rows of an average project
 * of the table (the table's rows over its projects), never one row, and the read's own key picks
 * the index. Use it where that key must pick the index: a read by a list of ids, a walk that a
 * LIMIT ends, or a join that finds each row's match by its key. A read that only scans a whole
 * window keeps the value: there the real size of a project that the statistics know picks a hash
 * join over a loop.
 */
export function projectParam(projectId: string): SQL<string> {
  return sql<string>`(select ${projectId}::uuid)`;
}
