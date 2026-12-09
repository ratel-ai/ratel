import type { ParserEvent } from "./adapters/parse-worker";

/**
 * The log lines of the RQL parser, for alerts in the log platform: a failed start is an error
 * (`rql_parser_start_failed`), a late or slow start and a parse in the server's process are
 * warnings (`rql_parser_late`, `rql_parser_slow_start`, `rql_parse_fallback`), and a start in time
 * is info (`rql_parser_ready`). Each line has `duration_ms` and the role of the process. A start
 * has `warmed_texts`, the warm-up texts the worker parsed first: zero is a cold worker. A parse
 * in process is logged at most once in `FALLBACK_LOG_EVERY_MS`, with the count since the last line.
 * No line has query text.
 */

type Fields = Record<string, unknown>;

export interface ParserLog {
  info: (fields: Fields, message: string) => void;
  warn: (fields: Fields, message: string) => void;
  error: (fields: Fields, message: string) => void;
}

export interface ParserLogOptions {
  /** The role of the process (`app.role`). */
  role: string;
  now?: () => number;
}

const FALLBACK_LOG_EVERY_MS = 10_000;

/** The reporter that `reportParserEvents` takes: it writes each event to `log`. */
export function parserLogReporter(
  log: ParserLog,
  { role, now = () => Date.now() }: ParserLogOptions,
): (event: ParserEvent) => void {
  let fallbacks = 0;
  let lastFallbackLine = Number.NEGATIVE_INFINITY;
  return (event) => {
    switch (event.kind) {
      case "ready":
        (event.slow ? log.warn : log.info)(
          {
            role,
            duration_ms: ms(event.startMs),
            waited_ms: ms(event.waitedMs),
            warmed_texts: event.warmedTexts,
          },
          event.slow ? "rql_parser_slow_start" : "rql_parser_ready",
        );
        return;
      case "late":
        log.warn({ role, duration_ms: ms(event.waitedMs) }, "rql_parser_late");
        return;
      case "start_failed":
        log.error(
          {
            role,
            reason: event.reason,
            error: event.message,
            duration_ms: ms(event.waitedMs),
            failures: event.failures,
            retry_in_ms: event.retryInMs,
          },
          "rql_parser_start_failed",
        );
        return;
      case "fallback": {
        fallbacks += 1;
        if (now() - lastFallbackLine < FALLBACK_LOG_EVERY_MS) return;
        lastFallbackLine = now();
        log.warn(
          {
            role,
            reason: event.reason,
            ...(event.project ? { project_id: event.project } : {}),
            duration_ms: ms(event.parseMs),
            count: fallbacks,
          },
          "rql_parse_fallback",
        );
        fallbacks = 0;
        return;
      }
    }
  };
}

function ms(value: number): number {
  return Math.round(value);
}
