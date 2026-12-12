import { argumentNamedIn } from "@/lib/readings/tool-explorer/reliability";
import { errorClassOf, suggestedToolOf } from "./fingerprint";

/**
 * What an error message says to change, read by rules: the argument it names,
 * a numeric limit with its unit, the tool to use instead, the account to
 * connect. A rule states a specific only when it read it exactly; a message it
 * cannot read gives nothing, and the fix then says the general change.
 *
 * A hint is names and numbers of the tool's own contract (an argument, a
 * limit, a tool id, a service's name). It never holds the message, a value the
 * agent sent or a list of allowed values: those can be the customer's content.
 */

export interface ErrorHint {
  /** The argument the message names, as the tool spells it. */
  argument?: string;
  /** The limit the message states. */
  limit?: { value: number; unit: LimitUnit };
  /** The tool the message says to use instead. */
  tool?: string;
  /** The service whose account the message asks to connect ("GitHub"). */
  account?: string;
  /**
   * Not read by a rule: what a decision model picked for a message the rules
   * could not classify, with how sure it was (`lib/session-issues/fix-questions.ts`,
   * behind `cloud-session-fix-suggestions`). Kept only at or above the threshold.
   */
  decided?: { fix: DecidedFix; probability: number };
  /** A decision model's answer for rejected arguments: the accepted values depend on the project or workspace (true), or are fixed (false). */
  valuesPerProject?: boolean;
}

/** The kinds of fix a decision model can pick for an error the rules cannot classify. */
export const DECIDED_FIXES = ["schema", "prerequisite", "tell-apart", "connect"] as const;
export type DecidedFix = (typeof DECIDED_FIXES)[number];

export const LIMIT_UNITS = ["characters", "items", "bytes", "tokens"] as const;
export type LimitUnit = (typeof LIMIT_UNITS)[number];

const MAX_NAME = 64;

/** Words the argument patterns can catch that are never an argument: joining words, and what a message calls its own subject. */
const NOT_AN_ARGUMENT = new Set([
  "or",
  "and",
  "but",
  "not",
  "nor",
  "if",
  "it",
  "its",
  "is",
  "are",
  "was",
  "be",
  "been",
  "which",
  "who",
  "what",
  "there",
  "here",
  "this",
  "that",
  "these",
  "those",
  "you",
  "your",
  "we",
  "they",
  "he",
  "she",
  "one",
  "none",
  "some",
  "any",
  "all",
  "each",
  "every",
  "no",
  "of",
  "to",
  "for",
  "in",
  "on",
  "at",
  "by",
  "with",
  "from",
  "the",
  "a",
  "an",
  "value",
  "values",
  "request",
  "input",
  "body",
  "payload",
  "error",
  "validation",
  "json",
  "argument",
  "arguments",
  "parameter",
  "parameters",
  "field",
  "fields",
  "property",
  "key",
  "type",
  "format",
  "data",
  "item",
  "items",
  "result",
  "response",
  "call",
  "tool",
  "operation",
  "action",
  "user",
  "agent",
  "task",
  "project",
  "document",
  "workspace",
  "account",
  "session",
  "token",
  "resource",
  "record",
  "entry",
  "file",
  "page",
  "content",
  "something",
  "nothing",
]);

/** A name spelled as code: snake_case, camelCase, or with a digit or a dot. */
const CODE_SHAPED = /^(?:[a-z]+(?:[A-Z][a-z0-9]*)+|[A-Za-z]+(?:[_.][A-Za-z0-9]+)+|[A-Za-z]+\d+)$/;

/** After a plain word, what makes it an argument: a rule about a value, never a state of the world ("Order is not shipped"). */
const VALUE_RULE =
  /^\s+(?:is required|is missing|is mandatory|cannot be (?:empty|blank|null|undefined)|must not be (?:empty|blank|null)|(?:must|should|has to) be (?:\d|at (?:most|least)|(?:no |not )?(?:more|less|longer|shorter|greater|fewer) than|between|one of|an? (?:string|number|integer|boolean|array|object|list|uuid|date|url|email|valid)\b|a valid\b|(?:shorter|longer|less|fewer|more)\b)|(?:is )?too (?:long|short|large|small)|exceeds)/i;

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function quotedIn(message: string, name: string): boolean {
  return new RegExp(`[\`'"]${escapeRegExp(name)}[\`'"]`).test(message);
}

function namedAsArgument(message: string, name: string): boolean {
  return new RegExp(
    `\\b(?:field|argument|parameter|param|property|key|attribute)s?\\s+[\`'"]?${escapeRegExp(name)}\\b`,
    "i",
  ).test(message);
}

/**
 * The argument a message names. `argumentNamedIn` reads it; this keeps it only
 * when the message really treats the word as an argument: it is spelled as
 * code, quoted, called a field or parameter, or followed by a rule about its
 * value. "Requested item was not found or is not accessible" names none.
 */
export function hintedArgument(message: string): string | null {
  const name = argumentNamedIn(message);
  if (!name || name.length > MAX_NAME || NOT_AN_ARGUMENT.has(name.toLowerCase())) return null;
  if (CODE_SHAPED.test(name) || quotedIn(message, name) || namedAsArgument(message, name))
    return name;
  const at = message.search(new RegExp(`\\b${escapeRegExp(name)}\\b`));
  return at >= 0 && VALUE_RULE.test(message.slice(at + name.length)) ? name : null;
}

const UNIT_WORDS: Readonly<Record<string, LimitUnit>> = {
  character: "characters",
  characters: "characters",
  char: "characters",
  chars: "characters",
  item: "items",
  items: "items",
  element: "items",
  elements: "items",
  entries: "items",
  byte: "bytes",
  bytes: "bytes",
  token: "tokens",
  tokens: "tokens",
};
const UNIT = "(characters?|chars?|items?|elements?|entries|bytes?|tokens?)";
const NUMBER = "(\\d{1,3}(?:,\\d{3})+|\\d+)";
/** A count and its unit, said as an upper bound: "10000 characters or less", "at most 50 items", "limit of 8,000 tokens". */
const LIMITS: readonly RegExp[] = [
  new RegExp(`${NUMBER}\\s+${UNIT}\\s+or\\s+(?:less|fewer)\\b`, "i"),
  new RegExp(
    `\\b(?:at most|no more than|not more than|up to|a maximum of|maximum of|max(?:imum)?(?: length| size)?(?: of| is|:)?|limit(?: of| is|:)|(?:less|fewer|shorter) than|not exceed|cannot exceed|must not exceed|exceeds(?: the)?(?: maximum| limit)?(?: of)?)\\s+${NUMBER}\\s+${UNIT}\\b`,
    "i",
  ),
  new RegExp(`\\b${NUMBER}[- ]${UNIT}\\s+(?:limit|maximum|max)\\b`, "i"),
];

/** The numeric limit a message states with its unit; null when it states none, or no unit. */
export function hintedLimit(message: string): ErrorHint["limit"] | null {
  for (const pattern of LIMITS) {
    const match = pattern.exec(message);
    if (!match) continue;
    // "fewer than 50" allows 49: the limit kept is the largest value that works.
    const value =
      Number(match[1]!.replace(/,/g, "")) -
      (/^(?:less|fewer|shorter) than\b/i.test(match[0]) ? 1 : 0);
    const unit = UNIT_WORDS[match[2]!.toLowerCase()];
    if (unit && Number.isSafeInteger(value) && value > 0) return { value, unit };
  }
  return null;
}

/** Capitalized words before "account" or "token" that are not a service's name. */
const NOT_A_SERVICE = new Set([
  "no",
  "your",
  "the",
  "a",
  "an",
  "valid",
  "invalid",
  "active",
  "missing",
  "expired",
  "please",
  "this",
  "that",
  "access",
  "bearer",
  "refresh",
  "auth",
  "oauth",
  "api",
  "user",
  "service",
  "session",
  "connected",
  "linked",
  "new",
  "any",
  "required",
  "personal",
  "authentication",
  "authorization",
  "login",
  "sign",
  "workspace",
  "account",
  "integration",
  "connection",
  "organization",
  "team",
  "project",
  "database",
  "server",
  "client",
  "provider",
  "external",
  "upstream",
  "third",
  "party",
  "mcp",
  "tool",
  "agent",
  "customer",
  "admin",
  "owner",
  "machine",
  "system",
  "default",
  "current",
  "stored",
  "saved",
  "linked",
]);
const SERVICE = "([A-Z][A-Za-z0-9]*(?:[ .-][A-Z][A-Za-z0-9]*){0,2})";
const ACCOUNTS: readonly RegExp[] = [
  new RegExp(
    `\\b(?:[Rr]e)?[Cc]onnect(?:ing)? (?:your|the|a|an) ${SERVICE} (?:account|workspace|integration|connection|organization|org|profile)\\b`,
  ),
  new RegExp(
    `\\b${SERVICE} (?:account|workspace|integration|connection) (?:is|was|has) (?:not|been) (?:connected|linked|disconnected|revoked|authorized)\\b`,
  ),
  new RegExp(
    `\\b[Nn]o (?:valid |active |stored )?${SERVICE} (?:access |oauth |api |auth )?(?:token|credentials?|key|login|session)\\b`,
  ),
  new RegExp(
    `\\b${SERVICE} (?:access |oauth |api |auth )?(?:token|credentials?|key|login|session) (?:is |has |was )?(?:missing|expired|revoked|invalid|not (?:set|found|provided|configured|available))\\b`,
  ),
  new RegExp(`\\b(?:[Ss]ign|[Ll]og) ?in (?:to|with) ${SERVICE}\\b`),
  new RegExp(`\\b(?:[Rr]e)?[Aa]uthenticate with ${SERVICE}\\b`),
];

/** The service whose account a message asks to connect; null when it names none. */
export function hintedAccount(message: string): string | null {
  for (const pattern of ACCOUNTS) {
    const name = pattern.exec(message)?.[1];
    if (!name || name.length > MAX_NAME) continue;
    // "No valid GitHub token": the words before the service's name are not part of it.
    const words = name.split(/[ .-]/).filter((word) => !NOT_A_SERVICE.has(word.toLowerCase()));
    if (words.length > 0) return words.join(" ");
  }
  return null;
}

/** Everything the rules read in one message; null when they read nothing. */
export function errorHint(message: string | null | undefined): ErrorHint | null {
  const raw = (message ?? "").trim();
  if (raw.length === 0) return null;
  const tool = suggestedToolOf(raw);
  const account = tool ? null : hintedAccount(raw);
  const limit = hintedLimit(raw);
  // Only a message about the arguments names one: "Tool search_documents is not available" is about the tool.
  const errorClass = errorClassOf(raw);
  const argument =
    errorClass === "validation" || errorClass === "limit" ? hintedArgument(raw) : null;
  const hint: ErrorHint = {
    ...(argument ? { argument } : {}),
    ...(limit ? { limit } : {}),
    ...(tool ? { tool } : {}),
    ...(account ? { account } : {}),
  };
  return Object.keys(hint).length > 0 ? hint : null;
}

/** A stored hint read back: only the known fields, each of the shape the rules write. Null when nothing is left. */
export function parseErrorHint(value: unknown): ErrorHint | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const text = (field: unknown) =>
    typeof field === "string" && field.length > 0 && field.length <= MAX_NAME ? field : null;
  const argument = text(raw.argument);
  const tool = text(raw.tool);
  const account = text(raw.account);
  const limitRaw = raw.limit as { value?: unknown; unit?: unknown } | null | undefined;
  const unit = LIMIT_UNITS.find((known) => known === limitRaw?.unit);
  const limit =
    unit &&
    typeof limitRaw?.value === "number" &&
    Number.isSafeInteger(limitRaw.value) &&
    limitRaw.value > 0
      ? { value: limitRaw.value, unit }
      : null;
  const decidedRaw = raw.decided as { fix?: unknown; probability?: unknown } | null | undefined;
  const fix = DECIDED_FIXES.find((known) => known === decidedRaw?.fix);
  const decided =
    fix &&
    typeof decidedRaw?.probability === "number" &&
    decidedRaw.probability >= 0 &&
    decidedRaw.probability <= 1
      ? { fix, probability: decidedRaw.probability }
      : null;
  const hint: ErrorHint = {
    ...(argument ? { argument } : {}),
    ...(limit ? { limit } : {}),
    ...(tool ? { tool } : {}),
    ...(account ? { account } : {}),
    ...(decided ? { decided } : {}),
    ...(typeof raw.valuesPerProject === "boolean"
      ? { valuesPerProject: raw.valuesPerProject }
      : {}),
  };
  return Object.keys(hint).length > 0 ? hint : null;
}
