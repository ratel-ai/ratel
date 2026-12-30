/**
 * Whether a tool's result is the record of some other thing (a span, a run, an order, a payment)
 * and not a report on the call itself. Both can carry `status: "failed"` or an `error`: in a
 * record they are data that the call returned, so the call worked.
 *
 * The span's own status does not settle it: OpenInference, Mastra, Traceloop, Strands, LangSmith
 * and the Ratel SDK set OK on each call that throws nothing, also on one that returned
 * `{"error": "not found"}`.
 */

/** The fields a report on a call is made of, in any case, with or without `_` and `-`. */
const REPORT_FIELDS: ReadonlySet<string> = new Set([
  // How the call went.
  ...["status", "state", "statuscode", "statustext", "httpstatus", "ok", "success", "iserror"],
  // Why.
  ...["code", "type", "reason", "message", "msg", "detail", "details", "description", "title"],
  ...["cause", "stack", "traceback", "hint", "help", "suggestion", "suggestions"],
  ...["retryable", "retryafter", "retryafterms"],
  // What the call was.
  ...["tool", "toolname", "command", "method", "path", "url", "query", "instance"],
  ...["input", "args", "arguments", "params", "parameters"],
  ...["requestid", "correlationid", "traceid", "toolcallid", "timestamp", "durationms"],
  // What it gave: an envelope around the data, or the output of a command.
  ...["data", "result", "results", "content", "output", "stdout", "stderr", "exitcode"],
]);
const ERROR_FIELD = /^errors?(?:code|type|name|message|msg|text|detail|details|description)?$/;
/** When the thing itself was made, ran or changed. A report has at most a `timestamp`. */
const LIFECYCLE_TIME =
  /^(?:created|updated|started|start|finished|completed|ended|end|failed|queued|scheduled|processed)(?:at|on|time|date)$/;

/** The id of another thing (`order_id`, `orderId`), not of the result itself (`id`). */
const REFERENCE = /[a-z0-9](?:_ids?|Ids?|ID)$/;

export function isRecordOfAThing(result: Record<string, unknown>): boolean {
  const keys = Object.keys(result).filter((key) => !isBlank(result[key]));
  if (keys.some((key) => LIFECYCLE_TIME.test(plain(key)))) return true;
  // An error beside other fields is most often a call that failed and echoes what it was asked
  // for, unless the result also has a status in words, as a thing with a life of its own does.
  if (typeof result.status !== "string" && typeof result.state !== "string") return false;
  const own = keys.filter((key) => !REPORT_FIELDS.has(plain(key)) && !ERROR_FIELD.test(plain(key)));
  return own.length > 0 && !isErrorReply(result, own);
}

/**
 * The common error reply that repeats the asked id: `{"status": "error", "message": "No such
 * order", "order_id": "A1"}`. Things fail with the status "failed", and rarely with only an id.
 */
function isErrorReply(result: Record<string, unknown>, own: readonly string[]): boolean {
  return (
    String(result.status).toLowerCase() === "error" &&
    Object.keys(result).some((key) => /^(?:message|msg|detail|error)/.test(plain(key))) &&
    own.every((key) => REFERENCE.test(key))
  );
}

function plain(key: string): string {
  return key.toLowerCase().replace(/[_-]/g, "");
}

function isBlank(value: unknown): boolean {
  return (
    value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)
  );
}
