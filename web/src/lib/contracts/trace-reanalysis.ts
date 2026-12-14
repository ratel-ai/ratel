/**
 * What one reanalysis did. `traces`: the ids found stored under the project. `spans`: their stored
 * spans. `rows`: the ledger rows written, 0 when every row was there already.
 */
export type TraceReanalysisResult = { traces: number; spans: number; rows: number };

/**
 * The analysis of traces that ingest stored and did not analyze (`ingested_only`), done later from
 * their stored spans, as ingest analyzes a trace: the same ledger rows, and the turn build queued.
 * Only the core writes its ledger, so it implements this and lends it to the edition through
 * `CompositionPorts.connect`. The edition decides which traces may be analyzed, and marks them
 * analyzed before it calls this: until then the analysis filter hides their rows.
 */
export type TraceReanalysisPort = {
  /**
   * Derives and stores the analysis rows of these traces of one project. Idempotent: a trace
   * reanalyzed again writes no row and queues no build. An id with no stored span is skipped.
   * Any number of ids: the core reads and writes them in parts. Throws when the rows cannot be
   * stored: call it again. A retry after rows were stored queues no build of its own: the turn
   * build's cron safety net reads the rows it has not built.
   */
  reanalyzeTraces(projectId: string, traceIds: readonly string[]): Promise<TraceReanalysisResult>;
};
