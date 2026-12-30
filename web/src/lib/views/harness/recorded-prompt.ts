import { renderPrompt, VARIABLE } from "@/lib/catalog/agent-config/domain";

/** The live prompt, or a candidate, in the system prompt that a trace recorded. Pure. */

export type PromptOfRun = {
  /** The text that is live when the run starts. */
  live: string;
  /** Each text that the prompt had while it was live, with the live one: a trace can be older. */
  served: readonly string[];
};

/**
 * The recorded system prompt with this text in place of the prompt that it has. The recorded one has
 * the values of the `{{name}}` variables, and an agent can add its own text around the prompt: both
 * stay. `found` false: no text of the prompt is in it (the code builds it, or the trace is of
 * another agent). A candidate then takes the whole place, and with no candidate it stays as it is.
 */
export function systemOf(
  recorded: string,
  { live, served }: PromptOfRun,
  candidate: string | null,
): { text: string; found: boolean } {
  const known = servedIn(recorded, served);
  if (!known) return { text: candidate ?? recorded, found: false };
  const next = candidate ?? live;
  // The same text again would only lose the spaces around it.
  if (next === known.template) return { text: recorded, found: true };
  const { start, end, values } = known.found;
  const text = renderPrompt(next, values).text;
  return { text: recorded.slice(0, start) + text + recorded.slice(end), found: true };
}

/**
 * The text of the prompt that a recorded system prompt has. The longest one first: a version often
 * starts with the whole text of the one before it.
 */
export function servedIn(
  recorded: string,
  served: readonly string[],
): { template: string; found: Found } | null {
  for (const template of served.toSorted((a, b) => b.length - a.length)) {
    const found = locate(recorded, template.trim());
    if (found) return { template, found };
  }
  return null;
}

type Found = { start: number; end: number; values: Record<string, string> };

/** Where the filled-in template is in the text, and the values of its variables. */
export function locate(text: string, template: string): Found | null {
  // The names are the odd parts, because the pattern has one group.
  const parts = template.split(VARIABLE);
  const literals = parts.filter((_, index) => index % 2 === 0);
  const names = parts.filter((_, index) => index % 2 === 1);
  if (literals.every((literal) => !literal.trim())) return null;
  const [first = ""] = literals;
  const start = first ? text.indexOf(first) : 0;
  if (start < 0) return null;
  const values: Record<string, string> = {};
  let end = start + first.length;
  for (const [index, name] of names.entries()) {
    const next = literals[index + 1] ?? "";
    const last = index === names.length - 1;
    // Nothing between two variables says where the first one ends.
    if (!next && !last) return null;
    const at = next ? text.indexOf(next, end) : text.length;
    if (at < 0) return null;
    const value = text.slice(end, at);
    if (Object.hasOwn(values, name) && values[name] !== value) return null;
    values[name] = value;
    end = at + next.length;
  }
  return { start, end, values };
}
