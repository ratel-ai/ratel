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

export function isRecordOfAThing(result: Record<string, unknown>): boolean {
  const fields = Object.entries(result)
    .filter(([, value]) => !isBlank(value))
    .map(([key]) => key.toLowerCase().replace(/[_-]/g, ""));
  if (fields.some((field) => LIFECYCLE_TIME.test(field))) return true;
  // An error beside other fields is most often a call that failed and echoes what it was asked
  // for, unless the result also has a status in words, as a thing with a life of its own does.
  const hasStatus = typeof result.status === "string" || typeof result.state === "string";
  return hasStatus && fields.some((field) => !REPORT_FIELDS.has(field) && !ERROR_FIELD.test(field));
}

function isBlank(value: unknown): boolean {
  return (
    value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)
  );
}
