import { MAX_NAME_CHARS, MAX_PROMPT_CHARS } from "./config";

/**
 * A scorer from the person's words, the pure part: the request to the project agent's model and
 * the check of its answer. The model writes a name and the criteria a judge checks each run
 * against: a scorer of the person's own, as the scorers page makes one from written criteria.
 */

export const SCORER_WORDS_MAX = 500;

export type ScorerWordsDraft = { name: string; criteria: string };

export type ScorerWordsParse = { ok: true; draft: ScorerWordsDraft } | { ok: false };

/** The longest criteria a draft keeps: a few sentences, well under a judge prompt's limit. */
const MAX_CRITERIA = Math.min(1_000, MAX_PROMPT_CHARS);
const NAME_FROM_CRITERIA = 60;

export const SCORER_WORDS_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name", "criteria"],
  properties: { name: { type: "string" }, criteria: { type: "string" } },
} as const;

/** Why the words cannot be asked for, or null. */
export function scorerWordsProblem(words: string): string | null {
  const text = words.trim();
  if (!text) return "Say what a good run does, or what the agent does.";
  if (text.length > SCORER_WORDS_MAX) return `Say it in at most ${SCORER_WORDS_MAX} characters.`;
  return null;
}

/** The model's request: the words, and what to write from them. */
export function scorerWordsRequest(words: string) {
  return {
    system: [
      "You write one scorer for an AI agent: the criteria a judge model checks each run against, pass or fail.",
      "The words say what a good run does, or describe the agent: then write the criteria that matter most for such an agent.",
      "criteria: one to three plain sentences about what a good run does, checkable from the run's messages and tool calls.",
      "name: a short title in sentence case, at most 50 characters.",
      "Answer with the JSON object only.",
    ].join("\n"),
    user: words.trim(),
    schema: SCORER_WORDS_SCHEMA as unknown as Record<string, unknown>,
  };
}

/** The model's answer as a scorer's name and criteria, or not ok when it has no criteria. */
export function parseScorerWords(text: string): ScorerWordsParse {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (!value || typeof value !== "object") return { ok: false };
  const answer = value as Record<string, unknown>;
  const criteria = typeof answer.criteria === "string" ? answer.criteria.trim() : "";
  if (!criteria) return { ok: false };
  const named = typeof answer.name === "string" ? answer.name.trim() : "";
  // A draft with no name is named after its criteria: the person can change it before adding it.
  const name = named || criteria.split("\n")[0]?.slice(0, NAME_FROM_CRITERIA).trim() || "Scorer";
  return {
    ok: true,
    draft: { name: name.slice(0, MAX_NAME_CHARS), criteria: criteria.slice(0, MAX_CRITERIA) },
  };
}
