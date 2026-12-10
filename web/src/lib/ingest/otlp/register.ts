import type { Registration } from "@/lib/contracts/registry";
import { clickHouseCopyStep, runCursorCopy, runOutboxCopy } from "@/lib/platform/clickhouse/write";
import {
  logsCursorCopy,
  logsOutboxCopy,
  modelCallsOutboxCopy,
  spansCursorCopy,
  spansOutboxCopy,
} from "./clickhouse-write";

/** OTLP ingest's registration: the copy of its spans, logs and model calls to ClickHouse (ADR-0024). */
export const ingestOtlpRegistration: Registration = {
  drainSteps: [
    clickHouseCopyStep("clickhouse_copy_spans", "spans", [
      runCursorCopy(spansCursorCopy),
      runOutboxCopy(spansOutboxCopy),
    ]),
    clickHouseCopyStep("clickhouse_copy_logs", "logs", [
      runCursorCopy(logsCursorCopy),
      runOutboxCopy(logsOutboxCopy),
    ]),
    clickHouseCopyStep("clickhouse_copy_model_calls", "modelCalls", [
      runOutboxCopy(modelCallsOutboxCopy),
    ]),
  ],
};
