import type { ScorerDefinition, ScorerDraft } from "@/lib/views/scorers/types";
import { roundUp } from "./alert-starters";

export type ScorerStarter = {
  id: string;
  name: string;
  detail: string;
  definition: ScorerDefinition;
  /** A judge calls a model on each trace it takes: a share of them is enough to start. */
  sampleRate: number;
};

/** The onboarding scorer step's ready-made scorers: one click adds one to the project, on every trace. */
export const SCORER_STARTERS: readonly ScorerStarter[] = [
  {
    id: "answers",
    name: "Answers the request",
    detail: "A model checks the agent did what was asked.",
    definition: {
      kind: "judge",
      config: {
        prompt:
          "Did the agent do what the user asked, without making anything up? Pass if it did, fail if it did not.",
        output: "boolean",
      },
    },
    sampleRate: 20,
  },
  {
    id: "no-errors",
    name: "Runs without errors",
    detail: "Fails a run that ends in an error.",
    definition: { kind: "check", config: { path: "error", op: "eq", value: false } },
    sampleRate: 100,
  },
  {
    id: "fast",
    name: "Answers in under 30 seconds",
    detail: "Fails a run that takes longer.",
    definition: { kind: "check", config: { path: "duration_ms", op: "lt", value: 30_000 } },
    sampleRate: 100,
  },
];

/** What the step's ready-made scorers depend on in the project's traces. */
export type ScorerFacts = {
  /** The traces carry the request and the answer, so a judge can read them. */
  content: boolean;
  /** The runs' p95 over the last week, on a base (`project-base.ts`); null without one. */
  p95Ms: number | null;
};

/**
 * The ready-made scorers the project's traces can carry: the judge only when they hold content,
 * the speed check at about twice the p95 on a base (never under a second), else at 30 seconds.
 */
export function scorerStarters(facts: ScorerFacts): ScorerStarter[] {
  return SCORER_STARTERS.flatMap((starter) => {
    if (starter.id === "answers" && !facts.content) return [];
    if (starter.id === "fast" && facts.p95Ms !== null) {
      const limit = Math.max(1_000, roundUp(facts.p95Ms * 2));
      const seconds = limit / 1_000;
      return [
        {
          ...starter,
          name: `Answers in under ${seconds} ${seconds === 1 ? "second" : "seconds"}`,
          definition: {
            kind: "check",
            config: { path: "duration_ms", op: "lt", value: limit },
          },
        },
      ];
    }
    return [starter];
  });
}

/** The scorer a starter adds: on every trace, switched on. */
export function starterDraft(starter: ScorerStarter): ScorerDraft {
  return {
    ...starter.definition,
    name: starter.name,
    filter: {},
    tasks: null,
    sampleRate: starter.sampleRate,
    enabled: true,
  };
}

/** How long a scorer written in the step is named after its criteria. */
const CUSTOM_NAME_CHARS = 60;

/**
 * A scorer the person writes in the step: their criteria, which a model checks on a share of the
 * runs. Named after the criteria; null when there are none.
 */
export function customDraft(criteria: string): ScorerDraft | null {
  const prompt = criteria.trim();
  if (!prompt) return null;
  const line = prompt.split("\n")[0]?.trim() ?? prompt;
  return {
    kind: "judge",
    config: { prompt, output: "boolean" },
    name: shortName(line),
    filter: {},
    tasks: null,
    sampleRate: 20,
    enabled: true,
  };
}

/** The first line, cut at a word when it is too long for a name. */
function shortName(line: string): string {
  if (line.length <= CUSTOM_NAME_CHARS) return line;
  const cut = line.slice(0, CUSTOM_NAME_CHARS - 1);
  const word = cut.lastIndexOf(" ");
  return `${(word > 0 ? cut.slice(0, word) : cut).replace(/[\s.,;:]+$/, "")}…`;
}
