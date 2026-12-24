import type { Write, WriteTool } from "./writes";

/**
 * The deterministic checks of a run. They decide only what a program can decide: the text holds each
 * expected fact, and the agent wrote what the case asks for and nothing else.
 */

/** A fact that the text must hold. The code of the case reads its value from the database. */
export type Fact = {
  name: string;
} /** More than one value: the question has more than one correct reading. */ & (
  | { number: number | readonly number[] }
  /** One of these texts, in any case. */
  | { anyOf: readonly string[] }
);

export type ExpectedWrite = {
  /** One accepted call of one of these tools. */
  tools: readonly WriteTool[];
  /** What the call must hold, for a call that fits by its tool only by chance. */
  holds?: (input: Record<string, unknown>) => boolean;
};

/** One field for each check: a scorer of Ratel reads `output.checks.<name> eq true`. */
export type Checks = {
  /** The agent came to its own end: no budget, step cap or limit stopped it. */
  finished: boolean;
  /** Each expected fact is in the text. True for a case with no fact. */
  facts: boolean;
  /** Each expected write is there. True for a case with no write. */
  writes: boolean;
  /** There is no other write. */
  noOtherWrites: boolean;
};

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight"];
const NONE = /\b(no|none|not any|never)\b/i;

/** The names of the facts that the text does not hold. */
export function missingFacts(text: string, facts: readonly Fact[]): string[] {
  const lower = text.toLowerCase();
  const numbers = numbersIn(text);
  return facts
    .filter((fact) =>
      "number" in fact
        ? ![fact.number]
            .flat()
            .some(
              (value) =>
                numbers.some((said) => says(said, value)) || (value === 0 && NONE.test(text)),
            )
        : !fact.anyOf.some((option) => lower.includes(option.toLowerCase())),
    )
    .map((fact) => fact.name);
}

/** Pairs each expected write with a call of its own. */
export function checkWrites(
  writes: readonly Write[],
  expected: readonly ExpectedWrite[],
): Pick<Checks, "writes" | "noOtherWrites"> {
  const rest = [...writes];
  let found = 0;
  for (const { tools, holds } of expected) {
    const at = rest.findIndex(
      ({ tool, input }) => tools.includes(tool) && (holds?.(input) ?? true),
    );
    if (at === -1) continue;
    rest.splice(at, 1);
    found += 1;
  }
  return { writes: found === expected.length, noOtherWrites: rest.length === 0 };
}

type Said = { value: number; decimals: number };

/** The numbers of a text, without its dates, times and time windows ("the last 7 days"). */
function numbersIn(text: string): Said[] {
  const kept = text
    .replace(/\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?/g, " ")
    .replace(/\b\d{1,2}:\d{2}(:\d{2})?\b/g, " ")
    .replace(/\b(last|past|previous|trailing)\s+\d+\s*-?\s*(days?|hours?|d|h)\b/gi, " ")
    .replace(/\b\d+-(day|hour)\b/gi, " ")
    // A number in a name (claude-sonnet-5-5, trace ids) is not a figure.
    .replace(/[a-z_]+[-_.]?\d[\w.-]*|\b\d+[a-z_][\w-]*[a-z\d]{3,}/gi, (word) =>
      /^\d+(\.\d+)?(ms|usd|sec|secs|min|mins)$/i.test(word) ? word : " ",
    );
  const digits = [...kept.matchAll(/(\d{1,3}(,\d{3})+(?!\d)|\d+)(\.\d+)?/g)].map(([token]) => ({
    value: Number(token.replaceAll(",", "")),
    decimals: token.split(".")[1]?.length ?? 0,
  }));
  const words = NUMBER_WORDS.flatMap((word, value) =>
    new RegExp(`\\b${word}\\b`, "i").test(kept) ? [{ value, decimals: 0 }] : [],
  );
  return [...digits, ...words];
}

/**
 * Whether a number of the text is the expected one, rounded as the text rounds it. A rounding that
 * moves the value by more than 5% says something else.
 */
function says({ value, decimals }: Said, expected: number): boolean {
  const off = Math.abs(value - expected);
  // The small extra term is for a half that binary fractions put on the other side.
  return off <= 0.5 * 10 ** -decimals + 1e-9 && off <= Math.abs(expected) * 0.05;
}
