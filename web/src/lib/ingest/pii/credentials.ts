import { findWithRule } from "@/lib/ingest/pii/detect-rules";
import { label } from "@/lib/ingest/pii/mask";
import { mergeFindings } from "@/lib/ingest/pii/merge";
import { readable } from "@/lib/ingest/pii/readable";
import { VENDOR_KEY_RULES } from "@/lib/ingest/pii/rules/vendor-keys";
import type { PiiFinding } from "@/lib/ingest/pii/types";

/**
 * The words of an error without the keys, tokens and passwords in them: `401 [API_KEY] refused`.
 * It runs for every project, on text of any size, so it reads the shapes of `vendor-keys.ts` only
 * and its time grows with the length of the text. `redactText` in `redact.ts` also reads JSON and
 * field names.
 */
export function maskCredentials(text: string): string {
  const view = readable(text);
  const read = view?.text ?? text;
  const findings = VENDOR_KEY_RULES.flatMap((rule) =>
    findWithRule(rule, { text: read, key: null }, { strict: false }),
  ).filter((finding) => !isUsualErrorText(finding, read));
  let out = "";
  let at = 0;
  for (const { type, start, end } of mergeFindings(findings, read)) {
    const [from, to] = view ? view.raw(start, end) : [start, end];
    if (from < at) continue;
    out += text.slice(at, from) + label(type);
    at = to;
  }
  return out + text.slice(at);
}

const BEFORE = 64;
/** A parser names the token it did not expect: `Unexpected token: 'myFunction'`. */
const PARSER_TOKEN =
  /\b(?:unexpected|unknown|unrecogni[sz]ed|unterminated|illegal|expected)\s+token["']?\s*[:=]\s*["']?$/i;
/** `myFunction`, `Name(foo)`, `<|endoftext|>`: short, with no digit. */
const PARSED = /^(?:[A-Za-z_]{1,19}(?:\([^\d\s)]{0,19}\)?)?|<\|[a-z_]{1,19}\|>)$/;
/** `Could not load credentials: InvalidCredentialsError`. */
const ERROR_NAME = /^[A-Za-z]{1,60}(?:Error|Exception):?$/;
/** `{"token":"identifier"}`, `{"api_key":"required"}`. */
const WORDS = /^(?=.{1,19}$)[a-z]+(?:[ _-][a-z]+)*$/;
/** `Missing credentials: src/auth.ts:12`. */
const FILE_PATH = /^[\w@.~-]*(?:\/[\w@.~-]+)+\.[a-z]{1,4}(?::\d+)*$/;
const PASSWORD_NAME = /(?:passw|secret)[\w.-]*\\?["']?\s*[:=]\s*\\?["']?$/i;
/** `Invalid Token req_011C…`: the id of a request. */
const REQUEST_ID = /^req[_-]/;

/** The rules that read a word and the value after it also find what an error says with that word. */
function isUsualErrorText({ rule, start, end }: PiiFinding, text: string): boolean {
  const value = text.slice(start, end);
  if (rule === "BEARER") return REQUEST_ID.test(value);
  if (rule !== "ASSIGNMENT") return false;
  const before = text.slice(Math.max(0, start - BEFORE), start);
  if (PARSER_TOKEN.test(before)) return PARSED.test(value);
  return (
    !PASSWORD_NAME.test(before) && [WORDS, FILE_PATH, ERROR_NAME].some((usual) => usual.test(value))
  );
}
