import type { HallucinationEvidence } from "@/lib/readings/trace-signals/hallucinations/kinds";
import { messageOf } from "@/lib/readings/trace-signals/outcomes/error-cause";

/**
 * What a failed call's error says the agent made up. Pure, and narrow on
 * purpose: a finding should be right when it fires, so a message that could
 * be about access, a limit, the setup (a missing key, config or file), a bare
 * HTTP status or the tool itself reads as nothing here (it stays a root
 * cause). Read from the words as sent, in memory; only the shape's id is kept.
 *
 *   unknown_tool        the error names a tool that does not exist;
 *   unknown_reference   "<record> not found" or "no <record> matched", with no
 *                       hint that access is why;
 *   value_not_allowed   the error lists the values it does take.
 */

type ErrorShape = "unknown_tool" | "unknown_reference" | "value_not_allowed";

interface ErrorShapeReading {
  shape: ErrorShape;
  evidence: HallucinationEvidence;
}

const MAX_CHARS = 2_000;

/**
 * The error names a tool as missing: "unknown tool", "no such function",
 * "tool_not_found", or a sentence that opens with the tool and says it is
 * missing. A tool word somewhere near "not found" is not enough: runtimes
 * name the tool that ran when they pass on its own error.
 */
const NAMES_TOOL =
  /\b(?:unknown|invalid|unrecogni[sz]ed) (?:tool|function)\b|\bno such (?:tool|function)\b|\b(?:tool|function)[ _]not[ _]found\b|^(?:the )?(?:tool|function) [`'"]?[\w.:/-]+[`'"]? (?:was |is )?(?:not found|does not exist|doesn'?t exist|not (?:available|registered|defined)|is not (?:available|registered|defined))\b/i;

/** A runtime's wrapper around the tool's own error: "Error executing tool get_issue: …", "Tool execution failed: …". */
const WRAPPER =
  /^(?:error (?:executing|calling|running|invoking) (?:tool|function)(?: [`'"]?[\w.:/-]+[`'"]?)?|(?:tool|function)(?: [`'"]?[\w.:/-]+[`'"]?)? (?:execution |call )?(?:failed|error)(?: for [`'"]?[\w.:/-]+[`'"]?)?)\s*[:—–-]\s*/i;

/** "Not found" that may be about access: a missing record and a hidden one are reported the same way. */
const ACCESS_HEDGE =
  /\bnot accessible\b|\b(?:no|have|has|without|lack(?:s|ing)?) access\b|\bpermissions?\b|\bnot (?:authori[sz]ed|allowed|permitted)\b|\bforbidden\b|\bdenied\b|\bprivate\b|\bnot (?:signed|logged) in\b|\bconnect your\b/i;

/** "<record> not found", read on the first sentence: at most a few words name the record. */
const NOT_FOUND =
  /^(?:the |that |this |requested |specified |given )*(?:[\w#-]+ ){0,4}?[\w#-]+ (?:was |were |is |could (?:not|n'?t) be )?(?:not found|does not exist|doesn'?t exist|do not exist)\b/i;
const NO_MATCH =
  /^no (?:[\w#-]+ ){0,4}?[\w#-]+ (?:matched|matches|matching|found|exists?|with (?:that|this|the given))\b/i;

const LISTS_VALUES =
  /\b(?:available|allowed|valid|supported|permitted|accepted)(?: (?:values?|options?|choices|statuses|types|keys))?(?: are| is)?:\s*\S|\bmust be one of\b|\bexpected one of\b|\bone of the following\b|\bis not a valid (?:\w+ )?(?:value|option|status|type|choice)\b|\binvalid enum\b/i;

/** JSON-RPC's unknown method (-32601): the agent called something the server does not have. */
const UNKNOWN_METHOD = /\bmethod not found\b/i;

/** A limit or quota: "allowed: 100 requests" is the limit, not the values a field takes. */
const LIMIT =
  /\brate[ -]?limit|\bquota\b|\btoo many requests\b|\bthrottl|\blimit (?:exceeded|reached)\b/i;

/** The setup is missing, not a record the agent named: a key, token, credential, config or file. */
const SETUP =
  /\b(?:api[ _-]?keys?|keys?|tokens?|credentials?|secrets?|passwords?|config(?:uration)?|settings|env(?:ironment)?(?: var(?:iable)?s?)?|certificates?|files?)\b/i;

/** A bare HTTP status line: "404 Not Found", "HTTP 404: Not Found", "Not Found". */
const STATUS_LINE = /^(?:http(?:\/[\d.]+)?\s*)?(?:\d{3}\s*[:—–-]?\s*)?not found\.?$/i;

/**
 * A state the record is in, not a value the field never takes: "a closed ticket cannot be set to
 * resolved. Reopen the ticket first." The value is allowed once the state changes. "First" and
 * "already" count only as an instruction and a state: both are also values and plain words.
 */
const STATE =
  /\bcannot be (?:set|changed|moved|updated)\b|\bcan'?t be (?:set|changed|moved|updated)\b|\breopen\b|\b(?:is|are|was|were|has|have|been) already\b|\balready been\b|\b(?:it|them|(?:the|this|that|its)(?: [\w-]+){1,3}) first\s*(?:[.;!)]|$)|\bwhile (?:it is|in)\b/i;

/** Not switched on for this account: what was named may well exist, and someone has to set it up. */
const NOT_SET_UP =
  /\bnot (?:yet )?(?:enabled|connected|installed|configured|activated|set up)\b|\bdisabled\b/i;

/** "<field> is not valid: …" lists values only when a list follows: commas, "or", "one of". */
const NOT_VALID_COLON = /\bnot valid:\s*(.*)$/i;
const A_LIST = /,|\bor\b|\bone of\b/i;

function listsValues(text: string): boolean {
  if (LIMIT.test(text) || STATE.test(text) || NOT_SET_UP.test(text)) return false;
  const notValid = NOT_VALID_COLON.exec(text);
  if (notValid) return A_LIST.test(notValid[1] ?? "");
  return LISTS_VALUES.test(text);
}

/** An error sent as a code, with no spaces: `result:http_404:project_not_found`, `not_a_saved_task`. */
const CODE = /^[\w.:-]+$/;
/** A code's parts that say nothing of their own: the lane, an HTTP status, a bare number. */
const CODE_PREFIX = /^(?:result|error|err|errors|http(?:_\d{3})?|status|\d+)$/i;

/** A code as its words: each part that says something, underscores and dashes as spaces; null when it is not a code. */
function codeWords(text: string): string[] | null {
  if (!CODE.test(text) || !/[_:]/.test(text)) return null;
  return text
    .split(":")
    .filter((part) => part !== "" && !CODE_PREFIX.test(part))
    .map((part) => part.replace(/[_-]+/g, " ").trim().toLowerCase());
}

/** A code that says the record the call named is missing: `<record> not found`, `not a <record>`, `no such <record>`, `unknown <record>`. */
const CODE_REFERENCE =
  /^(?:[a-z]+ ){0,3}?[a-z]+ not found$|^not an? [a-z]+(?: [a-z]+){0,3}$|^no such [a-z]+(?: [a-z]+){0,2}$|^unknown (?!error|failure|reason|issue|exception)[a-z]+$/;

/**
 * What a code can miss that is no record the agent names: a place on the web, a piece of the
 * runtime, a type a value has, a role the caller has.
 */
const NOT_A_RECORD =
  /\b(?:pages?|routes?|endpoints?|urls?|modules?|packages?|hosts?|hostnames?|domains?|servers?|services?|models?|sessions?|numbers?|integers?|strings?|arrays?|objects?|booleans?|admins?|members?|owners?|collaborators?)(?: not found)?$/;

function codeShapeOf(parts: readonly string[]): ErrorShapeReading | null {
  // The tool may be named after the code: `unknown_tool:create_comment`.
  if (parts.some((words) => NAMES_TOOL.test(words) || UNKNOWN_METHOD.test(words)))
    return { shape: "unknown_tool", evidence: "error_names_tool" };
  const words = parts.at(-1);
  if (!words || NOT_A_RECORD.test(words)) return null;
  if (LIMIT.test(words) || ACCESS_HEDGE.test(words) || SETUP.test(words)) return null;
  if (!CODE_REFERENCE.test(words)) return null;
  return {
    shape: "unknown_reference",
    evidence: /^no such|^unknown/.test(words) ? "no_entity_matched" : "entity_not_found",
  };
}

const firstSentence = (text: string): string => {
  const cut = text.search(/[.!?](?=\s)|\n|\s[—–-]\s/);
  return (cut < 0 ? text : text.slice(0, cut)).trim();
};

/** The shape of one error message; null when it says nothing a rule can stand on. */
export function errorShapeOf(raw: string | null | undefined): ErrorShapeReading | null {
  if (!raw || raw.trim() === "") return null;
  const text = messageOf(raw).slice(0, MAX_CHARS).replace(WRAPPER, "");
  const words = codeWords(text.trim());
  if (words !== null) return codeShapeOf(words);
  if (NAMES_TOOL.test(text) || UNKNOWN_METHOD.test(text))
    return { shape: "unknown_tool", evidence: "error_names_tool" };
  if (listsValues(text)) return { shape: "value_not_allowed", evidence: "lists_allowed_values" };
  if (ACCESS_HEDGE.test(text) || STATUS_LINE.test(text.trim())) return null;
  const first = firstSentence(text);
  if (SETUP.test(first)) return null;
  if (NO_MATCH.test(first)) return { shape: "unknown_reference", evidence: "no_entity_matched" };
  if (NOT_FOUND.test(first)) return { shape: "unknown_reference", evidence: "entity_not_found" };
  return null;
}
