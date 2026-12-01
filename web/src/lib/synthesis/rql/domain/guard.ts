import { fail, RqlCompileError } from "./errors";
import { RQL_LIMITS } from "./limits";

/**
 * The checks before the parse. The parser takes time that grows faster than the text, so the
 * compiler refuses, in linear passes, a text that is too long, a `$` that is not a parameter, an
 * escape string and a number with a letter or `_` directly after it (`refuseForeignTokens`), a
 * second statement after a `;`, a list of more than
 * `maxListItems` items and parentheses deeper than `maxExpressionDepth`. The count of statements,
 * items and parentheses skips quoted text, quoted names and comments.
 */

/** The words that start a clause: a comma list at the top level starts again after each one. */
const CLAUSE_WORDS = new Set(["select", "from", "where", "group", "having", "order", "limit"]);

/** The characters that end a `--` comment for the library lexer. */
const LINE_ENDS = new Set(["\n", "\r", "\u2028", "\u2029"]);

/** Stops the compile with an error when the text is out of bounds. */
export function guardText(text: string): void {
  if (text.length > RQL_LIMITS.maxTextChars) {
    fail(
      "query_too_long",
      `The query has ${text.length} characters. RQL reads at most ${RQL_LIMITS.maxTextChars}.`,
      "Write a shorter query: select fewer columns, or split the question into two queries.",
    );
  }
  refuseForeignTokens(text);
  // The count of list items at each depth of parentheses; index 0 is the top level.
  const items: number[] = [1];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === "'") {
      i = skipQuoted(text, i, "'");
      continue;
    }
    if (ch === '"') {
      i = skipQuoted(text, i, '"');
      continue;
    }
    if (ch === "-" && next === "-") {
      const end = lineEnd(text, i);
      i = end < 0 ? text.length : end + 1;
      continue;
    }
    if (ch === "#" && next === "-") {
      // One operator, as the parser reads it: its `-` does not start a comment.
      i += 2;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 2;
      continue;
    }
    if (ch === ";") {
      if (!onlySpaceAfter(text, i + 1)) {
        fail(
          "multiple_statements",
          "The query has more than one statement.",
          "Send one SELECT statement. Run a second query for a second question.",
        );
      }
      return;
    }
    if (ch === "(") {
      items.push(1);
      if (items.length - 1 > RQL_LIMITS.maxExpressionDepth) {
        fail(
          "syntax_error",
          `The query nests more than ${RQL_LIMITS.maxExpressionDepth} levels of parentheses.`,
          "Write a flatter expression.",
        );
      }
    } else if (ch === ")") {
      if (items.length > 1) items.pop();
    } else if (ch === ",") {
      const depth = items.length - 1;
      items[depth] += 1;
      if (items[depth] > RQL_LIMITS.maxListItems) {
        fail(
          "too_many_items",
          `The query has a list of more than ${RQL_LIMITS.maxListItems} items.`,
          `Give at most ${RQL_LIMITS.maxListItems} items in one list (IN, GROUP BY, ORDER BY or the select).`,
        );
      }
    } else if (items.length === 1 && isWordStart(text, i)) {
      const word = /^[A-Za-z_]+/.exec(text.slice(i, i + 16))?.[0] ?? "";
      if (CLAUSE_WORDS.has(word.toLowerCase())) items[0] = 1;
      i += Math.max(word.length, 1);
      continue;
    }
    i += 1;
  }
}

/**
 * Whether the text passes `guardText`. A stored text that does not pass must not reach the parser.
 */
export function passesGuard(text: string): boolean {
  try {
    guardText(text);
    return true;
  } catch (error) {
    if (error instanceof RqlCompileError) return false;
    throw error;
  }
}

/**
 * Refuses two tokens of Postgres that RQL does not have: a dollar-quoted string (`$$...$$`) and an
 * escape string (`E'...'`). Text in RQL is in single quotes only.
 *
 * The pass finds each place where the library lexer starts a token, so it reads the text as the
 * lexer does, not as Postgres does: only quoted text, a quoted name and a `--` comment hide a
 * character. The lexer reads the words of a block comment one by one, so a block comment hides
 * nothing. A `$` with a digit after it is a parameter, and the checker refuses it with its place.
 *
 * The pass also refuses a number with a letter or `_` directly after it (`1e3`, `1_000`, `0x1F`):
 * a number of RQL has digits and at most one point. The lexer would read the rest as a name, and
 * the name after a select item is its alias. A number in a block comment is not refused.
 */
function refuseForeignTokens(text: string): void {
  // How many block comments are open, as the lexer counts them.
  let comments = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    const next = text[i + 1];
    if (ch === "'" || ch === '"') {
      const end = ch === "'" ? closingQuote(text, i, "'") : lexedNameEnd(text, i);
      // The lexer stops with an error at a quote that does not close: it reads no more.
      if (end < 0) return;
      i = end;
    } else if (ch === "-" && next === "-") {
      const end = lineEnd(text, i);
      if (end < 0) return;
      i = end;
    } else if (ch === "#" && next === "-") {
      // One operator: its `-` does not start a comment.
      i += 2;
    } else if (ch === "/" && next === "*") {
      comments += 1;
      i += 2;
    } else if (ch === "*" && next === "/" && comments > 0) {
      comments -= 1;
      i += 2;
    } else if (isDigit(ch) || (ch === "." && isDigit(next))) {
      const end = numberEnd(text, i);
      if (comments === 0 && isWordStartChar(text[end])) {
        const word = wordEnd(text, end);
        fail(
          "invalid_literal",
          `The number ${text.slice(i, end)} has a letter or _ directly after it: ${text.slice(i, word)}.`,
          "Write a number with digits and at most one point: 1000, 0.001. RQL has no exponent (1e3), no _ between digits and no 0x, 0o or 0b number. Put a space before a name that follows a number.",
          { start: i, end: word },
        );
      }
      i = end;
    } else if (ch === "$" && isDigit(next)) {
      // A parameter is one token: its digits are no number.
      i = digitsEnd(text, i + 1);
    } else if (ch === "$") {
      fail(
        "syntax_error",
        "The query has a $ outside quoted text.",
        "Write text in single quotes: 'text'. RQL has no dollar-quoted text. In a /* comment */, write no $.",
        { start: i, end: i + 1 },
      );
    } else if ((ch === "e" || ch === "E") && next === "'" && !isWordChar(text[i - 1])) {
      fail(
        "postgres_syntax",
        "RQL has no escape strings (E'...').",
        "Write the text in single quotes: 'text'. Write a quote inside the text as two quotes: 'it''s'.",
        { start: i, end: i + 2 },
      );
    } else if (isWordStartChar(ch)) {
      // A name is one token: a digit in it is no number.
      i = wordEnd(text, i);
    } else {
      i += 1;
    }
  }
}

/** The index after the number that starts at `start`: digits, with at most one point. */
function numberEnd(text: string, start: number): number {
  const whole = digitsEnd(text, start);
  return text[whole] === "." ? digitsEnd(text, whole + 1) : whole;
}

function digitsEnd(text: string, start: number): number {
  let i = start;
  while (isDigit(text[i])) i += 1;
  return i;
}

/** The index after the name that starts at `start`. */
function wordEnd(text: string, start: number): number {
  let i = start;
  while (isWordChar(text[i])) i += 1;
  return i;
}

/**
 * The index after the quoted name that starts at `start`, or -1 when the lexer reads no name
 * there: no quote closes it, it is empty, or it holds a `*`.
 */
function lexedNameEnd(text: string, start: number): number {
  const end = closingQuote(text, start, '"');
  if (end - start < 3) return -1;
  return text.slice(start, end).includes("*") ? -1 : end;
}

/** The index of the first character that ends a `--` comment for the lexer, or -1. */
function lineEnd(text: string, from: number): number {
  for (let i = from; i < text.length; i += 1) {
    if (LINE_ENDS.has(text[i])) return i;
  }
  return -1;
}

/** The index after the closing quote, or the end of the text when no quote closes it. */
function skipQuoted(text: string, start: number, quote: string): number {
  const end = closingQuote(text, start, quote);
  return end < 0 ? text.length : end;
}

/** The index after the closing quote, or -1 when no quote closes it. A doubled quote is one quote. */
function closingQuote(text: string, start: number, quote: string): number {
  let i = start + 1;
  while (i < text.length) {
    if (text[i] === quote) {
      if (text[i + 1] === quote) {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i += 1;
  }
  return -1;
}

function isDigit(ch: string | undefined): boolean {
  return ch !== undefined && ch >= "0" && ch <= "9";
}

function isWordChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z0-9_]/.test(ch);
}

function isWordStartChar(ch: string | undefined): boolean {
  return ch !== undefined && /[A-Za-z_]/.test(ch);
}

function isWordStart(text: string, i: number): boolean {
  return /[A-Za-z_]/.test(text[i]) && !/[A-Za-z0-9_$]/.test(text[i - 1] ?? "");
}

/** Whether only spaces and comments follow `from`. */
function onlySpaceAfter(text: string, from: number): boolean {
  const rest = text
    .slice(from)
    .replace(/--[^\n\r\u2028\u2029]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");
  return rest.trim() === "";
}
