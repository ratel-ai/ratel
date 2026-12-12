import { createHash } from "node:crypto";
import { classifyError } from "@/lib/readings/tool-explorer/reliability";
import type { ErrorClass, ErrorFingerprint } from "./types";

/**
 * One fingerprint per cause of an error. Two messages that differ only in
 * what they name (an id, a number, a quoted value, an address) get the same
 * fingerprint, so "Task 4f2a not found" a hundred times is one row.
 *
 * Only the first sentence is kept: what follows it is advice or a list of
 * allowed values, which changes from call to call without changing the cause.
 */

const MAX_TEMPLATE = 160;
/** A first sentence shorter than this says too little to stand alone: the next one is kept with it. */
const MIN_SENTENCE = 12;
/** A bare code longer than this is not a code. */
const MAX_CODE = 48;

/** Taken out before the first sentence is cut: an address or a quoted value can hold a full stop. */
const NAMED: readonly [RegExp, string][] = [
  [/\bhttps?:\/\/[^\s"'<>)]+/gi, "<url>"],
  [/\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g, "<email>"],
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<id>"],
  [
    /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?(?![A-Za-z0-9_])/g,
    "<time>",
  ],
  [/"[^"\n]{1,200}"/g, '"<value>"'],
  [/'[^'\n]{2,200}'(?![a-z])/g, "'<value>'"],
  [/`[^`\n]{1,200}`/g, "`<value>`"],
];

const VALUES: readonly [RegExp, string][] = [
  [/\b[0-9a-f]{12,}\b/gi, "<id>"],
  // A token mixing letters and digits (1MR3ZZDE, tsk_9f2c, ORD-48213): an id, not a word.
  [/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{6,}\b/g, "<id>"],
  // A number, with or without a unit after it (30s, 500ms, 10MB).
  [/(?<![A-Za-z0-9_])\d+(?:[.,]\d+)*(?=(?:ms|[smh]|[kmg]?b|%)?(?![A-Za-z0-9_]))/gi, "<n>"],
];

/** A bare code: one token of letters, digits and separators, with no sentence around it. */
const CODE = /^[A-Za-z][A-Za-z0-9]*(?:[_.:-][A-Za-z0-9]+)*$/;
/** A status code is the cause, so it keeps its number (500 and 404 differ): one that leads the message or is named as one. */
const STATUS = /(?:^|\b(?:status|http|code|error)\D{0,12})([45]\d\d)\b/i;
/** A status code set aside as one private-use character while the other numbers are replaced. */
const STATUS_MARK = /[-]/g;
const MARK_BASE = 0xe000;

/** The tool itself is missing: an unknown, unregistered or turned-off tool, function or operation. */
const TOOL_UNAVAILABLE =
  /\b(?:unknown|unrecognized|unsupported|no such|undefined)\s+(?:tool|function|method|action|operation)\b|\b(?:tool|function|method|action|operation)\b[^.]{0,40}?\b(?:not found|does not exist|not available|not registered|not enabled|is disabled|unavailable)\b/i;
/**
 * An account or a login the call needs is not there: "No valid GitHub token
 * available", "please connect your account", "not authenticated".
 */
const NOT_CONNECTED =
  /\bno (?:valid |active )?[\w ]{0,30}?(?:token|credentials?|api key)\b|\b(?:token|credentials?|api key|session)\b[^.]{0,30}?\b(?:is |are |has |have )?(?:missing|expired|revoked|not (?:set|provided|configured))\b|\b(?:re)?connect your\b|\bnot (?:connected|authenticated|logged in|signed in)\b|\b(?:log|sign) ?in (?:is )?(?:required|again)\b|\b(?:re)?authenticat(?:e|ion) (?:is )?(?:required|needed)\b/i;
/** A tool id as an error names it: lowercase words joined by `_` or `.` (`get_document_content`). */
const TOOL_ID = "[a-z][a-z0-9]*(?:[_.][a-z0-9]+)+";
/** The error says which tool to use instead: "use get_document_content to read its text instead", "instead, call filter_tasks". */
const USE_INSTEAD = new RegExp(
  `\\b(?:use|call|try)\\s+[\`'"]?(${TOOL_ID})[\`'"]?[^.!?]{0,80}?\\binstead\\b|\\binstead[,:]?\\s+(?:use|call|try)\\s+[\`'"]?(${TOOL_ID})`,
  "i",
);

/** The tool an error message says to use instead; null when it names none. */
export function suggestedToolOf(message: string | null | undefined): string | null {
  const match = USE_INSTEAD.exec(message ?? "");
  return match?.[1] ?? match?.[2] ?? null;
}

const RATE_LIMIT = /\b(rate.?limit|too many requests|quota|throttl)/i;
const TIMEOUT = /\b(timed? ?out|timeout|deadline exceeded|etimedout)\b/i;
const PERMISSION =
  /\b(forbidden|unauthori[sz]ed|permission|access denied|not allowed to|not permitted)\b/i;
const LIMIT =
  /\b(\d[\d,]* (?:characters|items|bytes|tokens) or (?:less|fewer)|exceeds|too (?:long|large|many)|limit (?:of|is|exceeded)|payload too large)\b/i;
const STATUS_CLASS: Readonly<Record<string, ErrorClass>> = {
  "401": "permission",
  "403": "permission",
  "408": "timeout",
  "413": "limit",
  "429": "rate_limit",
  "504": "timeout",
};

function flatten(message: string): string {
  return message.replace(STATUS_MARK, "").replace(/\s+/g, " ").trim();
}

function statusOf(flat: string): { code: string; index: number } | null {
  const match = STATUS.exec(flat);
  return match
    ? { code: match[1]!, index: match.index + match[0].length - match[1]!.length }
    : null;
}

function firstSentence(text: string): string {
  const ends = /[.!?](?=\s|$)/g;
  for (let match = ends.exec(text); match; match = ends.exec(text)) {
    if (match.index >= MIN_SENTENCE) return text.slice(0, match.index);
  }
  return text;
}

/** The message's first sentence with what it names taken out. */
export function errorTemplate(message: string): string {
  let out = flatten(message);
  const status = statusOf(out);
  if (status)
    out =
      out.slice(0, status.index) +
      String.fromCharCode(MARK_BASE + Number(status.code)) +
      out.slice(status.index + status.code.length);
  for (const [pattern, replacement] of NAMED) out = out.replace(pattern, replacement);
  out = firstSentence(out);
  for (const [pattern, replacement] of VALUES) out = out.replace(pattern, replacement);
  return out
    .replace(STATUS_MARK, (mark) => String(mark.charCodeAt(0) - MARK_BASE))
    .replace(/[.!?:;,\s]+$/, "")
    .slice(0, MAX_TEMPLATE);
}

/** Whether a message is a bare code (or a bare status number) with no detail: nothing in it says what to change. */
export function isBareCode(message: string): boolean {
  const flat = message.trim();
  return (
    flat.length === 0 || (flat.length <= MAX_CODE && (CODE.test(flat) || /^\d{3}$/.test(flat)))
  );
}

export function errorClassOf(message: string): ErrorClass {
  // A code reads as words: validation_failed is a validation error.
  const words = message.replace(/[_.:-]+/g, " ");
  const status = statusOf(flatten(message))?.code;
  // The message names the tool to use: that is what to act on, whatever else it says.
  if (suggestedToolOf(message)) return "wrong_tool";
  if (TOOL_UNAVAILABLE.test(words)) return "tool_unavailable";
  if (NOT_CONNECTED.test(words)) return "not_connected";
  if (RATE_LIMIT.test(words)) return "rate_limit";
  if (TIMEOUT.test(words)) return "timeout";
  if (PERMISSION.test(words)) return "permission";
  if (LIMIT.test(message)) return "limit";
  if (status && STATUS_CLASS[status]) return STATUS_CLASS[status];
  return classifyError(words);
}

export function fingerprintError(message: string | null | undefined): ErrorFingerprint {
  const raw = (message ?? "").trim();
  if (raw.length === 0)
    return { key: "none", template: "No message", errorClass: "other", noDetail: true };
  const template = errorTemplate(raw) || raw.slice(0, MAX_TEMPLATE);
  const suggestedTool = suggestedToolOf(raw);
  return {
    ...(suggestedTool ? { suggestedTool } : {}),
    key: createHash("sha256").update(template.toLowerCase()).digest("hex").slice(0, 16),
    template,
    errorClass: errorClassOf(raw),
    noDetail: isBareCode(raw),
  };
}
