import { fmtCost } from "@/lib/platform/format";
import { formatDuration, formatPercent } from "@/lib/synthesis/traces/v2/format";
import { fixHref } from "@/lib/views/fixes/href";
import type { FixKind } from "@/lib/views/fixes/kinds";
import type { Fix } from "@/lib/views/fixes/types";
import { changedCases } from "./changed-cases";
import { harnessPartHref, harnessRunHref } from "./paths";
import { MAX_TRAINING_ANSWERS } from "./plan";
import type { AgentAnswers } from "./queries";
import { partOfRun } from "./run-part";
import type { HarnessArmResultRow, HarnessCandidateRow, HarnessRunRow } from "./schema";
import { separation } from "./separation";
import type { ShipState } from "./ship";

/**
 * The agent as the Harness page and `get_harness_map` show it: its parts, what is known about each,
 * and the suggestions that wait there. Pure. A fact that nothing measured is said in words, never 0.
 */

/** In the order of a run: what the model gets, the model, and what it uses. */
export const PART_IDS = ["prompt", "playbook", "skills", "llm", "tools", "calls"] as const;
export type PartId = (typeof PART_IDS)[number];

export function isPartId(value: string): value is PartId {
  return (PART_IDS as readonly string[]).includes(value);
}

export const PART_TITLES: Record<PartId, string> = {
  prompt: "System prompt",
  playbook: "Playbook",
  skills: "Skills",
  llm: "LLM",
  tools: "Tool catalog",
  calls: "Tool calls",
};

/**
 * The part that a fix changes. Null: no part here fits, so the fix is only on the Fixes page. The
 * type fails for a kind with no entry.
 */
export const FIX_PARTS: Record<FixKind, PartId | null> = {
  "prompt-edit": "prompt",
  skill: "skills",
  model: "llm",
  // What the catalog has, and what it says.
  rewrite: "tools",
  retire: "tools",
  merge: "tools",
  combine: "tools",
  build: "tools",
  schema: "tools",
  fold: "tools",
  enrich: "tools",
  split: "tools",
  "tell-apart": "tools",
  rename: "tools",
  "fewer-results": "tools",
  // How a call runs.
  "fail-clearly": "calls",
  faster: "calls",
  parallel: "calls",
  limit: "calls",
  prerequisite: "calls",
  preload: "calls",
  direct: "calls",
  connect: "calls",
  // A check in the agent's own code, and a fix that can change anything.
  check: null,
  agent_fix: null,
};

/** The store of the traces did not answer, which is not the same as "the traces have none". */
export type Unread = "unread";

/** What the reads found. Null: the traces do not show it. */
export type AgentFacts = {
  /** The closed turns of the last 7 days. */
  tasksLastWeek: number;
  /** Any trace or turn in the days that the reads look at. */
  hasTraces: boolean;
  /** The Catalog prompt that this agent runs with, and how many others are live. */
  prompt: { name: string; version: number; others: number } | null;
  /** With no Catalog prompt, what the newest run found in the traces. Null: no run looked. */
  promptInTraces: "shared" | "differs" | "missing" | null;
  /** The live playbook. */
  playbook: { version: number; lessons: number } | null;
  skills: number;
  tools: number;
  /** The models of the newest traces, the most used first, with the means of one answer. */
  llm: { models: string[]; costUsd: number | null; latencyMs: number | null } | Unread | null;
  /** The mean tool calls of one task. Null: no task. */
  callsPerTask: number | null;
  /** The runs that every scorer passed. Null: no scorer has a pass or a fail. */
  scored: { passed: number; runs: number } | Unread | null;
};

/** One run that ended, with what it learned. */
export type RunResult = {
  run: Pick<
    HarnessRunRow,
    "id" | "projectId" | "promptId" | "promptName" | "outcomeCode" | "finishedAt" | "createdAt"
  >;
  candidate: Pick<HarnessCandidateRow, "id" | "kind">;
  arms: readonly Pick<HarnessArmResultRow, "arm" | "passRate" | "caseResults">[];
  ship: Pick<ShipState, "state" | "shipment" | "changed">;
};

/** The run that goes on now. */
export type OpenRun = Pick<
  HarnessRunRow,
  "id" | "projectId" | "part" | "status" | "methods" | "split"
> & { agentAnswers: AgentAnswers };

type OpenFix = Pick<Fix, "id" | "kind" | "kindLabel" | "title" | "why">;

export type Suggestion = {
  id: string;
  source: "harness" | "fix";
  title: string;
  text: string;
  href: string;
  /** Set on a result of Harness: its run and its candidate. */
  runId: string | null;
  candidateId: string | null;
};

export type PartWork = {
  /** "Learning", and how far it is. */
  label: string;
  text: string;
  /** 0 to 1. Null: nothing says how far it is. */
  share: number | null;
  href: string;
};

export type MapPart = {
  id: PartId;
  title: string;
  href: string;
  /** The name of the model. Null for each other part: its fact has the name. */
  name: string | null;
  /** One short fact, or in words that the traces do not show it. */
  fact: string;
  /** False: `fact` says what is missing. */
  known: boolean;
  facts: Array<{ label: string; value: string }>;
  suggestions: Suggestion[];
  /** A run that trains this part now. */
  work: PartWork | null;
  /** Why a run cannot improve this part now. Null: it can, or no run improves such a part. */
  blocked: string | null;
};

export type AgentMap = {
  hasTraces: boolean;
  user: string;
  answer: string;
  parts: MapPart[];
  /** The newest result of Harness that waits for a person. */
  ready: Suggestion | null;
  /** False: the fixes could not be read, or not all of them, so a part can have more. */
  fixesComplete: boolean;
};

export function agentMap(input: {
  projectId: string;
  facts: AgentFacts;
  /** Ended runs with a candidate, the newest first. */
  results: readonly RunResult[];
  openRun: OpenRun | null;
  /** The open fixes. Null: they could not be read. */
  fixes: readonly OpenFix[] | null;
  /** The fix sources that could not be read. */
  fixesFailed?: number;
}): AgentMap {
  const { projectId, facts, openRun, fixes } = input;
  const learned = harnessSuggestions(input.results);
  const work = openRun && workOf(openRun);
  const about = partFacts(facts);
  return {
    hasTraces: facts.hasTraces,
    user:
      facts.tasksLastWeek === 0
        ? "No task in the last 7 days"
        : `${count(facts.tasksLastWeek, "task")} in 7 days`,
    answer:
      facts.scored === "unread"
        ? "The scores could not be read"
        : facts.scored
          ? `${formatPercent(facts.scored.passed / facts.scored.runs)} pass your scorers`
          : "No scorer has a result",
    parts: PART_IDS.map((id) => ({
      id,
      title: PART_TITLES[id],
      href: harnessPartHref(projectId, id),
      name: null,
      ...about[id],
      suggestions: [
        ...learned.filter(({ part }) => part === id).map(({ suggestion }) => suggestion),
        ...(fixes ?? []).filter(({ kind }) => FIX_PARTS[kind] === id).map(ofFix(projectId)),
      ],
      work: work?.part === id ? work.work : null,
      blocked: id === "prompt" ? noPromptToRewrite(facts) : null,
    })),
    ready: learned[0]?.suggestion ?? null,
    fixesComplete: fixes !== null && !input.fixesFailed,
  };
}

/**
 * The candidates that beat the baseline and wait for a person, the newest first. For each prompt,
 * and for the playbook, only the newest one counts: with a newer one that went live, an older one
 * is history. A gain that the test does not prove is no suggestion.
 */
export function harnessSuggestions(
  results: readonly RunResult[],
): Array<{ part: PartId; suggestion: Suggestion }> {
  const settled = new Set<string>();
  return results.flatMap(({ run, candidate, arms, ship }) => {
    const subject = candidate.kind === "playbook" ? "playbook" : `prompt:${run.promptId}`;
    if (settled.has(subject)) return [];
    if (ship.shipment) {
      settled.add(subject);
      return [];
    }
    // A person copies a prompt that is not in the Catalog: Ratel cannot publish it.
    const toCopy = candidate.kind === "prompt" && run.promptId === null && !ship.changed;
    if (ship.state !== "ready" && !toCopy) return [];
    const changed = changedCases(arms, candidate.kind);
    if (run.outcomeCode === "unreliable" || !changed) return [];
    if (separation(changed.better.length, changed.worse.length) !== "better") return [];
    settled.add(subject);
    const rateOf = (arm: string) =>
      formatPercent(arms.find((one) => one.arm === arm)?.passRate ?? null);
    const of = candidate.kind === "prompt" && run.promptName ? ` for ${run.promptName}` : "";
    return [
      {
        part: candidate.kind,
        suggestion: {
          id: `harness:${candidate.id}`,
          source: "harness" as const,
          title: `New ${candidate.kind}${of} is ready`,
          text: `Passes ${rateOf(candidate.kind)} of the test, up from ${rateOf("baseline")}.`,
          href: harnessRunHref(run.projectId, run.id),
          runId: run.id,
          candidateId: candidate.id,
        },
      },
    ];
  });
}

function ofFix(projectId: string) {
  return ({ id, title, why }: OpenFix): Suggestion => ({
    id,
    source: "fix",
    title,
    text: why,
    href: fixHref(projectId, { peek: id }),
    runId: null,
    candidateId: null,
  });
}

/** Where the open run is at work. */
function workOf(run: OpenRun): { part: PartId; work: PartWork } | null {
  const part = partOfRun(run);
  if (!part) return null;
  const href = harnessRunHref(run.projectId, run.id);
  if (run.status === "scoring") {
    const of = 2 * (run.split?.test.length ?? 0);
    const done = run.agentAnswers.test;
    return {
      part,
      work: {
        label: "Testing",
        text: of > 0 ? `${done} of at most ${of} test answers` : "The test starts",
        share: of > 0 ? Math.min(1, done / of) : null,
        href,
      },
    };
  }
  if (run.status === "queued") {
    return { part, work: { label: "Waiting", text: "The run starts soon", share: null, href } };
  }
  return {
    part,
    work: {
      label: "Learning",
      text:
        run.agentAnswers.training > 0
          ? `${run.agentAnswers.training} of at most ${MAX_TRAINING_ANSWERS} answers`
          : "Reads your past answers",
      // A training can end early, so nothing says how far it is.
      share: null,
      href,
    },
  };
}

type About = Pick<MapPart, "fact" | "known" | "facts"> & { name?: string };

const PROMPT_IN_TRACES: Record<NonNullable<AgentFacts["promptInTraces"]>, string> = {
  shared: "In your traces, not in the Catalog",
  differs: "Not the same in your traces",
  missing: "Your traces do not show it",
};

/** A run rewrites one prompt: the one in the Catalog, or the one that the traces share. */
function noPromptToRewrite({ prompt, promptInTraces }: AgentFacts): string | null {
  if (prompt || promptInTraces === null || promptInTraces === "shared") return null;
  const why =
    promptInTraces === "differs"
      ? "your traces have different prompts"
      : "your traces do not show the prompt";
  return `Ratel cannot rewrite the prompt: it is not in the Catalog, and ${why}. Improve the playbook instead, or add the prompt to the Catalog.`;
}

function partFacts(facts: AgentFacts): Record<PartId, About> {
  const { prompt, promptInTraces, playbook, skills, tools, llm, callsPerTask } = facts;
  const missing = (fact: string): About => ({ fact, known: false, facts: [] });
  return {
    prompt: prompt
      ? {
          fact: `${prompt.name}, v${prompt.version}`,
          known: true,
          facts: [
            { label: "Name", value: prompt.name },
            { label: "Live version", value: String(prompt.version) },
            ...(prompt.others > 0
              ? [{ label: "Other live prompts", value: String(prompt.others) }]
              : []),
          ],
        }
      : { ...missing("Not in the Catalog"), ...(promptInTraces && inTraces(promptInTraces)) },
    playbook: playbook
      ? {
          fact: `${count(playbook.lessons, "lesson")}, v${playbook.version}`,
          known: true,
          facts: [
            { label: "Lessons", value: String(playbook.lessons) },
            { label: "Live version", value: String(playbook.version) },
          ],
        }
      : missing("No lessons yet"),
    skills:
      skills > 0
        ? {
            fact: count(skills, "skill"),
            known: true,
            facts: [{ label: "Skills", value: String(skills) }],
          }
        : missing("No skills seen"),
    llm:
      llm === "unread"
        ? missing("The traces could not be read")
        : llm?.models[0]
          ? {
              name: llm.models[0],
              fact: llmFact(llm),
              known: true,
              facts: [
                { label: llm.models.length > 1 ? "Models" : "Model", value: llm.models.join(", ") },
                {
                  label: "Cost of one answer",
                  value: llm.costUsd === null ? "Not known" : fmtCost(llm.costUsd),
                },
                {
                  label: "Time of one answer",
                  value: llm.latencyMs === null ? "Not known" : formatDuration(llm.latencyMs),
                },
              ],
            }
          : missing("Your traces name no model"),
    tools:
      tools > 0
        ? {
            fact: count(tools, "tool"),
            known: true,
            facts: [{ label: "Tools", value: String(tools) }],
          }
        : missing("No tools seen"),
    calls:
      callsPerTask === null || callsPerTask === 0
        ? missing("No tool calls seen")
        : {
            fact: `${perTask(callsPerTask)} for each task`,
            known: true,
            facts: [{ label: "Tool calls for each task", value: perTask(callsPerTask) }],
          },
  };
}

function inTraces(found: NonNullable<AgentFacts["promptInTraces"]>): Partial<About> {
  return { fact: PROMPT_IN_TRACES[found], known: found === "shared" };
}

function llmFact({ costUsd, latencyMs }: Exclude<AgentFacts["llm"], Unread | null>): string {
  const parts = [
    ...(costUsd === null ? [] : [fmtCost(costUsd)]),
    ...(latencyMs === null ? [] : [formatDuration(latencyMs)]),
  ];
  return parts.length > 0 ? `${parts.join(", ")} an answer` : "Cost and time not known";
}

function perTask(calls: number): string {
  return calls < 0.1 ? "Fewer than 0.1" : String(Math.round(calls * 10) / 10);
}

function count(value: number, noun: string): string {
  return `${value.toLocaleString("en-US")} ${noun}${value === 1 ? "" : "s"}`;
}
