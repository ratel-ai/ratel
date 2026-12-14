import type { SQL, SQLWrapper } from "drizzle-orm";

/**
 * What keeps analysis off a trace that was stored but not analyzed (`TraceOutcome`). The
 * open-source edition analyzes every trace and has no condition.
 */
export interface AnalysisFilterPort {
  /**
   * A SQL condition over the core database, true for a row whose trace analysis may read, or
   * undefined for no filter. It must be true for a null trace id and never null, and a single SQL
   * operand: a caller may negate it. `projectId` is a value or a column. Asked once per query,
   * and async because an edition decides it per organization.
   */
  analyzedTraceCondition(
    projectId: string | SQLWrapper,
    traceId: SQLWrapper,
  ): Promise<SQL | undefined>;
  /**
   * The trace ids of the project that analysis must skip, first seen since `since`: the reads of
   * ClickHouse leave them out (`platform/clickhouse/analyzed.ts`). Absent or empty: none.
   */
  skippedTraceIds?(projectId: string, since: Date): Promise<readonly string[]>;
}
