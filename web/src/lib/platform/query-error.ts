/** Drizzle's `DrizzleQueryError` message: `Failed query: <sql>\nparams: <values>`. */
const FAILED_QUERY = "Failed query: ";
const PARAMS = /\nparams: [\s\S]*$/;

/**
 * The error to send to the exception tracker: a failed query keeps its SQL but loses its parameter
 * values (in the message, the stack and `params`). So one query is one issue there, whatever its
 * parameters, and no value leaves the process. Any other error is returned as it is. The log keeps
 * the original error, with the full text.
 */
export function withoutQueryParams(error: unknown): unknown {
  if (!(error instanceof Error)) return error;
  const message = messageWithoutQueryParams(error.message);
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

/** The message of a failed query without its parameter values; any other message as it is. */
export function messageWithoutQueryParams(message: string): string {
  return message.startsWith(FAILED_QUERY) ? message.replace(PARAMS, "") : message;
}
