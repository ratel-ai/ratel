/**
 * Which stored prompt version a model call ran with, from the text of its system instructions
 * (RTL-2303, ADR-0030). Pure.
 *
 * The SDK names the version on the span when it read the prompt from Ratel (`ratel.prompt.*`).
 * Without that, ingest compares the system text of the call with the project's stored prompt
 * texts: the published versions and the candidates of its Catalog prompts. A version matches when
 * its text, with each run of whitespace read as one space, is inside the system text. The rules:
 *
 * - The longest match wins: a version that extends an older one is the one that ran.
 * - The same text in several versions of one prompt is its most recent version; a published
 *   version wins over a candidate with the same text (a copy that was never live).
 * - The same longest text in two prompts is ambiguous: no match.
 * - A text shorter than `MIN_PROMPT_CHARS` tells nothing: it never matches.
 * - A `{{name}}` variable, which the SDK fills, matches any text, also none: the literal parts of
 *   the version, without the spaces at their edges, must come in its order. Its length is the
 *   length of those parts.
 * - Only the first `MAX_SYSTEM_CHARS` of the system text are read, so the cost has a bound.
 *
 * Only the result is stored on the span, never the text.
 */

/** One stored prompt text: a published version, or a candidate (no version). */
export type PromptCandidate = {
  /** The prompt's name, as the SDK asks for it. */
  name: string;
  /** The version number; null for a candidate that is not published. */
  version: number | null;
  /** The candidate's id; null for a version. */
  candidateId: string | null;
  text: string;
  createdAt: Date;
};

export type PromptMatch =
  | { name: string; version: number }
  | { name: string; version: null; candidateId: string };

/** A candidate ready to match: the literal parts between its variables, normalized. */
export type PreparedCandidate = PromptCandidate & { parts: readonly string[]; length: number };

/** The candidates, ready to match: the long enough ones, longest first. */
export type PreparedCandidates = readonly PreparedCandidate[];

/** The system text read for a match, in characters. */
export const MAX_SYSTEM_CHARS = 100_000;
/** A prompt text shorter than this, normalized, is too common to tell a version. */
export const MIN_PROMPT_CHARS = 20;

/** A `{{name}}` variable of a Catalog prompt, which the SDK fills. */
const VARIABLE = /\{\{\s*[\w.-]+\s*\}\}/g;

/** The stored version whose text the system text holds, or null (none, or ambiguous). */
export function matchPrompt(system: string, candidates: PreparedCandidates): PromptMatch | null {
  if (candidates.length === 0 || !system) return null;
  const text = normalizePromptText(system.slice(0, MAX_SYSTEM_CHARS));
  let best: PreparedCandidate | null = null;
  let ambiguous = false;
  for (const candidate of candidates) {
    // Longest first: once a match is found, a shorter text cannot win.
    if (best && candidate.length < best.length) break;
    if (!holds(text, candidate.parts)) continue;
    if (!best) {
      best = candidate;
    } else if (candidate.name !== best.name) {
      ambiguous = true;
    } else if (newer(candidate, best)) {
      best = candidate;
    }
  }
  if (!best || ambiguous) return null;
  return best.version === null
    ? { name: best.name, version: null, candidateId: best.candidateId ?? "" }
    : { name: best.name, version: best.version };
}

/** Each run of whitespace as one space, trimmed. */
export function normalizePromptText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Prepare once per project: drop the texts too short or too long to match, longest first. */
export function preparePromptCandidates(rows: readonly PromptCandidate[]): PreparedCandidates {
  return rows
    .map((row) => {
      const parts = normalizePromptText(row.text)
        .split(VARIABLE)
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      return { ...row, parts, length: parts.reduce((sum, part) => sum + part.length, 0) };
    })
    .filter((row) => row.length >= MIN_PROMPT_CHARS && row.length <= MAX_SYSTEM_CHARS)
    .sort((a, b) => b.length - a.length);
}

/** Whether the text holds each part, in order. The earliest place of each part is the best. */
function holds(text: string, parts: readonly string[]): boolean {
  let from = 0;
  for (const part of parts) {
    const at = text.indexOf(part, from);
    if (at < 0) return false;
    from = at + part.length;
  }
  return true;
}

/**
 * The better of two matching texts of one prompt: a published version over a candidate, then the
 * later one, then the higher version.
 */
function newer(a: PromptCandidate, b: PromptCandidate): boolean {
  if ((a.version === null) !== (b.version === null)) return a.version !== null;
  const byTime = a.createdAt.getTime() - b.createdAt.getTime();
  if (byTime !== 0) return byTime > 0;
  return (a.version ?? Number.MAX_SAFE_INTEGER) > (b.version ?? Number.MAX_SAFE_INTEGER);
}
