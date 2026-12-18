/** Drizzle's `DrizzleQueryError` message: `Failed query: <sql>\nparams: <values>`. */
const FAILED_QUERY = "Failed query: ";
const PARAMS = /\nparams: [\s\S]*$/;

/** Postgres SQLSTATE codes and socket codes: fixed text, never a value. */
const SAFE_CODE = /^(?:[0-9A-Z]{5}|E[A-Z_]{2,20})$/;

/** Names of the SQLSTATE codes a failed query here most often has. */
const SQLSTATE_NAMES: Readonly<Record<string, string>> = {
  "08000": "connection exception",
  "08003": "connection does not exist",
  "08006": "connection failure",
  "40001": "serialization failure",
  "40P01": "deadlock detected",
  "42P01": "undefined table",
  "42703": "undefined column",
  "53300": "too many connections",
  "55P03": "lock not available",
  "57014": "query canceled",
  "57P01": "admin shutdown",
  "57P03": "cannot connect now",
};

/** Driver messages with no value in them: `pg`'s connection and client timeout errors. */
const SAFE_MESSAGES = [
  /^timeout exceeded when trying to connect$/,
  /^Connection terminated( unexpectedly| due to connection timeout)?$/,
  /^Query read timeout$/,
  /^Client has encountered a connection error and is not queryable$/,
];

/**
 * Why a failed query failed, from its driver error, in words that carry no value: the error's
 * code (with the SQLSTATE's name when known) or one of the known value-free messages.
 */
function reasonOf(cause: unknown): string | undefined {
  if (!(cause instanceof Error)) return undefined;
  const code = (cause as { code?: unknown }).code;
  if (typeof code === "string" && SAFE_CODE.test(code)) {
    const name = SQLSTATE_NAMES[code];
    return name ? `${code} ${name}` : code;
  }
  return SAFE_MESSAGES.some((pattern) => pattern.test(cause.message)) ? cause.message : undefined;
}

/**
 * The error to send to the exception tracker: a failed query keeps its SQL but loses its parameter
 * values (in the message, the stack and `params`). So one query is one issue there, whatever its
 * parameters, and no value leaves the process. Its message starts with why it failed, taken from
 * the driver error (`Failed query (57014 query canceled): <sql>`), because alerts cut the title
 * after the SQL. Any other error is returned as it is. The log keeps the original error, with the
 * full text.
 */
export function withoutQueryParams(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const message = withReason(messageWithoutQueryParams(error.message), error.cause);
  if (message === error.message) return error;
  const copy = Object.create(
    Object.getPrototypeOf(error),
    Object.getOwnPropertyDescriptors(error),
  ) as Error & { params?: unknown };
  copy.message = message;
  // V8's `stack` is an accessor bound to the original: the copy gets a plain value.
  Object.defineProperty(copy, "stack", {
    value: error.stack?.replace(error.message, message),
    writable: true,
    configurable: true,
  });
  delete copy.params;
  return copy;
}

function withReason(message: string, cause: unknown): string {
  if (!message.startsWith(FAILED_QUERY)) return message;
  const reason = reasonOf(cause);
  return reason ? `Failed query (${reason}): ${message.slice(FAILED_QUERY.length)}` : message;
}

/** The message of a failed query without its parameter values; any other message as it is. */
export function messageWithoutQueryParams(message: string): string {
  return message.startsWith(FAILED_QUERY) ? message.replace(PARAMS, "") : message;
}
