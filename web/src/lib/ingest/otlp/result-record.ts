/**
 * Whether a tool's result is the record of some other thing (a span, a run, an order, a payment)
 * and not a report on the call itself. Both can carry `status: "failed"` or an `error`: in a
 * record they are data that the call returned, so the call worked.
 *
 * The span's own status does not settle it: OpenInference, Mastra, Traceloop, Strands, LangSmith
 * and the Ratel SDK set OK on each call that throws nothing, also on one that returned
 * `{"error": "not found"}`. So the result needs a sign of a record; without one it is a report.
 */

/** The fields a report on a call is made of, in any case, with or without `_` and `-`. */
const REPORT_FIELDS: ReadonlySet<string> = new Set([
  // How the call went.
  ...["status", "state", "statuscode", "statustext", "httpstatus", "ok", "success", "iserror"],
  // Why.
  ...["code", "type", "reason", "detail", "details", "description", "title"],
  ...["cause", "stack", "traceback", "hint", "help", "suggestion", "suggestions"],
  ...["retryable", "retryafter", "retryafterms"],
  // What the call was.
  ...["tool", "toolname", "command", "method", "path", "url", "query", "instance"],
  ...["input", "args", "arguments", "params", "parameters"],
  ...["requestid", "correlationid", "traceid", "toolcallid"],
  ...["timestamp", "duration", "durationms", "elapsed", "executiontime"],
  // What it gave: an envelope around the data, or the output of a command.
  ...["data", "result", "results", "content", "output", "stdout", "stderr"],
  ...["exitcode", "exitstatus", "returncode"],
]);
const ERROR_FIELD = /^errors?(?:code|type|name|message|msg|text|detail|details|description)?$/;
/** The words that say why, beside an `error` field. */
const REASON_FIELD = /^(?:reason|details?|description)$/;
const FAILED_WORD = /^(?:error|errored|failed|failure)$/i;
const OWN_ID = /^(?:id|uuid)$/;
/** When a thing was stored. */
const STORED_TIME = /^(?:created|updated|modified)(?:at|on|time|date)$/;
/** When a thing ran. Only the `…_at` form: `start_date` and `endTime` are often asked for. */
const RUN_TIME = /^(?:started|finished|completed|ended|failed|queued|scheduled|processed)at$/;

export function isRecordOfAThing(result: Record<string, unknown>): boolean {
  const { status, state } = result;
  const fields = Object.keys(result)
    .filter((key) => !isBlank(result[key]))
    .map((key) => key.toLowerCase().replace(/[_-]/g, ""));
  const has = (pattern: RegExp) => fields.some((field) => pattern.test(field));

  if (has(STORED_TIME)) return true;
  if (typeof status === "string" && has(RUN_TIME)) return true;
  // An error with no failed status is a call that failed, often beside what it was asked for.
  if (![status, state].some((word) => typeof word === "string" && FAILED_WORD.test(word)))
    return false;
  if (has(OWN_ID) || has(RUN_TIME)) return true;
  // A reply words its failure for the reader: `{"status": "error", "message": "No such city"}`.
  if (has(/^(?:message|msg)$/)) return false;
  if (String(status).toLowerCase() === "error" && (has(ERROR_FIELD) || has(REASON_FIELD)))
    return false;
  return fields.some((field) => !REPORT_FIELDS.has(field) && !ERROR_FIELD.test(field));
}

function isBlank(value: unknown): boolean {
  return (
    value === null || value === undefined || value === "" || (Array.isArray(value) && !value.length)
  );
}
