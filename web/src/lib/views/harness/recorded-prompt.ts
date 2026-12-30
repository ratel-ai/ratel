import { renderPrompt, VARIABLE } from "@/lib/catalog/agent-config/domain";

/** A prompt candidate in the system prompt that a trace recorded. Pure. */

/**
 * The recorded system prompt with the base prompt of the run replaced by the candidate. The
 * recorded one has the values of the `{{name}}` variables, and an agent can add its own text around
 * the prompt: both stay. `whole`: the text is not in the recorded prompt (another version, or a
 * prompt that the code builds), so the candidate takes the whole place.
 */
export function withCandidate(
  recorded: string,
  baseText: string,
  candidate: string,
): { text: string; whole: boolean } {
  const found = locate(recorded, baseText.trim());
  if (!found) return { text: candidate, whole: true };
  const { start, end, values } = found;
  const text = renderPrompt(candidate, values).text;
  return { text: recorded.slice(0, start) + text + recorded.slice(end), whole: false };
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
