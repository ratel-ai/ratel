import type { Registration } from "@/lib/contracts/registry";
import { clickHouseCopyStep, runCursorCopy, runOutboxCopy } from "@/lib/platform/clickhouse/write";
import {
  logsCursorCopy,
  logsOutboxCopy,
  spansCursorCopy,
  spansOutboxCopy,
} from "./clickhouse-write";

/** OTLP ingest's registration: the copy of its spans and logs to ClickHouse (ADR-0024). */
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
  ],
};
