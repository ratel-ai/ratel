/** Socket error codes of a connection that broke or did not open in time. */
const TRANSIENT_CODES = new Set(["ECONNRESET", "ETIMEDOUT", "ECONNREFUSED", "EPIPE", "EAI_AGAIN"]);

/**
 * Messages of a connection that broke or did not open in time: `@clickhouse/client`'s request
 * timeout, and `pg`'s connection failures.
 */
const TRANSIENT_MESSAGES = [
  /^Timeout error\.$/,
  /^Connection terminated/,
  /^timeout exceeded when trying to connect$/,
];

/** How deep `cause` is followed: a Drizzle error wraps the driver's error once. */
const MAX_CAUSE_DEPTH = 5;

/**
 * Whether `error` (or an error in its `cause` chain) is a short-lived connection failure that the
 * same call can pass a moment later. A slow query (a statement timeout) is not: it is slow again.
 */
export function isTransientError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current instanceof Error; depth++) {
    if (isTransientItself(current)) return true;
    current = current.cause;
  }
  return false;
}

function isTransientItself(error: Error): boolean {
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && TRANSIENT_CODES.has(code)) return true;
  return TRANSIENT_MESSAGES.some((pattern) => pattern.test(error.message));
}
