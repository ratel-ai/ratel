import { type Attributes, trace } from "@opentelemetry/api";
import { getLogger, type LogError } from "@/lib/platform/logger";
import { reportServerException } from "@/lib/platform/telemetry";

export interface ResilientReadDeps {
  addSpanEvent?: (name: string, attributes: Attributes) => void;
  logError: LogError;
  reportServerException: typeof reportServerException;
}

export interface ResilientReadParams<T> {
  /** snake_case identifier of the read, surfaced in logs and capture props. */
  operation: string;
  /** Distinct id the failure is attributed to, e.g. `project:<id>`. */
  distinctId: string;
  /** Value returned when the read fails, so the page can still render. */
  fallback: T;
  load: () => Promise<T>;
  /**
   * Past this many ms the page stops waiting: the fallback is returned and the read reported as
   * timed out. The read itself is not cancelled (a statement timeout does that); a result or a
   * failure that comes later is dropped. Absent, the page waits as long as the read takes.
   */
  timeoutMs?: number;
}

/** A read that did not finish within its `timeoutMs`. */
export class ReadTimeoutError extends Error {
  constructor(operation: string, timeoutMs: number) {
    super(`${operation} did not finish in ${timeoutMs} ms`);
    this.name = "ReadTimeoutError";
  }
}

function withinLimit<T>(read: Promise<T>, operation: string, timeoutMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ReadTimeoutError(operation, timeoutMs)), timeoutMs);
  });
  // A failure after the limit belongs to nobody: keep it from becoming an unhandled rejection.
  read.catch(() => undefined);
  return Promise.race([read, limit]).finally(() => clearTimeout(timer));
}

const logger = getLogger("observability/resilient-read");
const defaultDeps: ResilientReadDeps = {
  addSpanEvent: (name, attributes) => trace.getActiveSpan()?.addEvent(name, attributes),
  logError: (message, error, fields) => logger.error({ ...fields, err: error }, message),
  reportServerException,
};

/**
 * Run a non-critical read and degrade to `fallback` if it fails, so one slow or
 * failing supplementary query (KPIs, experiment detection) can't take down the
 * whole page. Never silent: the original error is logged and reported before
 * the fallback is returned.
 */
export async function loadOrFallback<T>(
  { operation, distinctId, fallback, load, timeoutMs }: ResilientReadParams<T>,
  deps: ResilientReadDeps = defaultDeps,
): Promise<T> {
  try {
    const read = load();
    return await (timeoutMs === undefined ? read : withinLimit(read, operation, timeoutMs));
  } catch (error) {
    const timedOut = error instanceof ReadTimeoutError;
    deps.logError("read degraded to fallback", error, { operation });
    deps.addSpanEvent?.("read_degraded", { operation, ...(timedOut ? { timed_out: true } : {}) });
    deps.reportServerException(error, distinctId, {
      operation,
      degraded: true,
      ...(timedOut ? { timed_out: true } : {}),
    });
    return fallback;
  }
}
