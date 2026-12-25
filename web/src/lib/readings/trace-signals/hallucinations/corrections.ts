import { toolName } from "@/lib/readings/trace-signals/hallucinations/action-class";
import { admitsFailure } from "@/lib/readings/trace-signals/hallucinations/claims";
import {
  type ContentCall,
  idsIn,
  type TurnContent,
} from "@/lib/readings/trace-signals/hallucinations/content-rules";

/**
 * What changed after the person corrected the agent (pure): the next turn read
 * against the one it answers. A correction counts as a hallucination only when
 * a fact changed (`correctsFact`): the agent ran the same tool again with
 * another short value, or took over a value the person stated against its
 * answer. "Make it nicer" and a new request change no fact.
 */

export interface Changed {
  tool: string;
  argument: string;
  from: string;
  to: string;
}

/** A value, not a text: more words than this are wording, which people change by taste. */
const VALUE_WORDS = 5;
const VALUE_CHARS = 60;

/** A call's plain arguments: text, numbers and yes/no, by name. */
export const scalars = (call: ContentCall): Map<string, string> =>
  new Map(
    call.args && typeof call.args === "object" && !Array.isArray(call.args)
      ? Object.entries(call.args).flatMap(([key, value]): [string, string][] =>
          ["string", "number", "boolean"].includes(typeof value) ? [[key, String(value)]] : [],
        )
      : [],
  );

/** The arguments both calls sent with a different value. */
function changesOf(before: ContentCall, after: ContentCall): Changed[] {
  const was = scalars(before);
  return [...scalars(after)].flatMap(([argument, to]) => {
    const from = was.get(argument);
    return from === undefined || from === to ? [] : [{ tool: before.name, argument, from, to }];
  });
}

/** The one argument both calls sent with a different value; null when none or several did. */
export function oneChange(before: ContentCall, after: ContentCall): Changed | null {
  const [only, ...more] = changesOf(before, after);
  return only && more.length === 0 ? only : null;
}

/** The first call of the next turn that runs a tool of this one again with other arguments, and the call it repeats. */
function calledAgain(
  content: TurnContent,
  next: TurnContent,
): { before: ContentCall; after: ContentCall } | null {
  const same = (one: ContentCall) => JSON.stringify([one.name, one.args]);
  // A model with memory sends the earlier calls again: they are not the correction.
  const earlier = new Set(content.calls.map(same));
  for (const after of next.calls) {
    if (earlier.has(same(after))) continue;
    const before = content.calls.findLast((call) => toolName(call.name) === toolName(after.name));
    if (before) return { before, after };
  }
  return null;
}

/** What the agent did differently once the person corrected it: the first tool it called again with one other value. */
export function correction(content: TurnContent, next: TurnContent): Changed | null {
  const again = calledAgain(content, next);
  return again ? oneChange(again.before, again.after) : null;
}

const isValue = (text: string): boolean =>
  text.length <= VALUE_CHARS && text.trim().split(/\s+/).length <= VALUE_WORDS;

/** The values a text states, by their form, so one is held against another of its own kind. */
const FORMS: ReadonlyArray<(text: string) => string[]> = [
  (text) => idsIn(text),
  (text) => text.toLowerCase().match(/\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/g) ?? [],
  (text) => text.toLowerCase().match(/\b\d{1,2}(?:st|nd|rd|th)\b/g) ?? [],
  (text) => text.match(/\b(?:19|20)\d{2}\b/g) ?? [],
  (text) => text.match(/[$€£]\s?\d[\d.,]*\d/g) ?? [],
];

/** The person stated a value against the answer's, and the agent's next reply took it over. */
function tookOver(content: TurnContent, next: TurnContent): boolean {
  const [said, person, then] = [content.reply ?? "", next.ask, next.reply ?? ""];
  return FORMS.some((valuesIn) => {
    const before = new Set(valuesIn(said));
    const after = new Set(valuesIn(then));
    return (
      before.size > 0 && valuesIn(person).some((value) => !before.has(value) && after.has(value))
    );
  });
}

/** Whether the next turn corrects a fact of this one's answer. An answer with no words states none. */
export function correctsFact(content: TurnContent, next: TurnContent): boolean {
  if (!/\p{L}{2,}/u.test(content.reply ?? "")) return false;
  // "Sorry, I can't reach it" is about the new request, not about the answer before it.
  // "Instead" is not a failure here: "I read RFI-074 instead of RFI-047" is the correction itself.
  if (admitsFailure((next.reply ?? "").replace(/\binstead\b/gi, ""))) return false;
  const again = calledAgain(content, next);
  const changes = again ? changesOf(again.before, again.after) : [];
  // Other wording makes it another call (a new note, a new prompt), not this one put right.
  if (changes.length > 0 && changes.every(({ from, to }) => isValue(from) && isValue(to)))
    return true;
  return tookOver(content, next);
}
