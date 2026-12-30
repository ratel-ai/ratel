import type { WindowDays } from "@/lib/readings/trace-signals/view";
import type { CraftedToolDef, NewToolTally, Verdict } from "@/lib/views/eval-gate/types";
import {
  type AbilityGroups,
  abilityFixable,
  type MissingAbilityRow,
} from "@/lib/views/health/missing-abilities/model";
import { healthPeekHref } from "@/lib/views/health/session-issues/paths";
import { sessionReplayHref } from "@/lib/views/session-replay/view";
import type { ArchivedFix } from "./archived";
import { fixHref } from "./href";
import type { FixMeasured } from "./session-effect";
import type { SessionSuggestion } from "./session-suggestions";
import type { FixIssueRef } from "./types";

/**
 * "Build a tool to schedule inspections": the fix of a missing ability, what
 * people asked for and the agent replied it cannot do. A Fix source of its own
 * (`ability`), told in the row's words, so the issue and its fix never
 * disagree. The fix itself is not stored: when no task needs it any more, it is
 * gone. Only that it shipped (`fix_shipments`) or was archived is kept, by its id.
 * It says how many requests were refused, never what task completion gains: a
 * refusal may be the right answer.
 * Only a named ability has one: "Other things" name no tool to build. Pure.
 */

/** The days Fixes reads missing abilities over, whatever window Agent health shows. */
export const ABILITY_FIX_DAYS = 30 satisfies WindowDays;
/** Sessions a fix's Panel links to, newest first. */
const SESSIONS = 5;

export interface AbilityFixInput {
  row: MissingAbilityRow;
  /** Its newest sessions. */
  sessionIds: readonly string[];
  /** The oldest task of the window that asked for it. */
  firstSeenAt: string;
  /** The drafted definition the test replays; absent or null before the draft. */
  tool?: CraftedToolDef | null;
  /** What its newest test on past runs proved; absent or null when it proved nothing (`provenTest`). */
  test?: NewToolTally | null;
  /** A draft found another tool for it, and people are still refused or the tools changed: ask again. */
  recheck?: boolean;
}

/** Every missing ability's fix, by what a person did with it. */
export interface AbilityFixes {
  /** Most tasks first. */
  open: readonly AbilityFixInput[];
  /** Shipped, with the refused requests before and since. */
  applied: readonly { input: AbilityFixInput; appliedAt: string; measured: FixMeasured }[];
  archived: readonly ArchivedFix[];
}

/** A test counts only when the tool did refused requests, clearly, and good runs were tried and none broke; else null. */
export const provenTest = (
  verdict: Verdict | null,
  tally: NewToolTally | null | undefined,
): NewToolTally | null =>
  verdict === "better" && tally && tally.solved > 0 && tally.good > 0 && tally.broken === 0
    ? tally
    : null;

const count = (n: number, one: string, many: string): string =>
  `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** "With the tool, the agent did 3 of 3 requests it had refused. All 2 good runs stayed good." */
export function testText({ refused, solved, good }: NewToolTally): string {
  const kept =
    good === 0
      ? ""
      : good === 1
        ? " The 1 good run stayed good."
        : ` All ${good} good runs stayed good.`;
  return `With the tool, the agent did ${solved} of ${count(refused, "request", "requests")} it had refused.${kept}`;
}

export const ABILITY_FIX_PREFIX = "ability:";
export const isAbilityFix = (fixId: string): boolean => fixId.startsWith(ABILITY_FIX_PREFIX);
/** The hash of an ability's issue id, which says nothing of what was asked. */
export const abilitySubject = (issueId: string): string => issueId.split(":").at(-1) ?? issueId;

export const abilityFixId = (issueId: string): string =>
  `${ABILITY_FIX_PREFIX}${abilitySubject(issueId)}`;

const TOOL_TO = "Build a tool to ";
const tool = (ability: string): string => `${TOOL_TO}${ability}`;

/** What a fix's title says the tool does ("schedule inspections"); null for another title. */
export const abilityOfFixTitle = (title: string): string | null =>
  title.startsWith(TOOL_TO) ? title.slice(TOOL_TO.length).trim() || null : null;

const inputsOf = (drafted: CraftedToolDef) => {
  const { properties, required } = drafted.parameters as {
    properties?: Record<string, unknown>;
    required?: readonly string[];
  };
  const names = Object.keys(properties ?? {}).map((name) => ({
    name: `\`${name}\``,
    needed: required?.includes(name) ?? false,
  }));
  return {
    needed: names.filter(({ needed }) => needed).map(({ name }) => name),
    optional: names.filter(({ needed }) => !needed).map(({ name }) => name),
  };
};

/** What to do, in the words a person reads; the whole definition is in `abilityPrompt`. */
export function abilitySuggestion({
  row,
  tool: drafted,
}: Pick<AbilityFixInput, "row" | "tool">): SessionSuggestion {
  if (!drafted) return row.suggestion;
  const { needed, optional } = inputsOf(drafted);
  const inputs = [
    needed.length > 0 ? `It needs ${needed.join(", ")}` : "",
    optional.length > 0
      ? `${needed.length > 0 ? "and" : "It"} can take ${optional.join(", ")}`
      : "",
  ].filter(Boolean);
  const [, ...rest] = row.suggestion.steps;
  return {
    ...row.suggestion,
    steps: [
      `Add \`${drafted.name}\`: ${drafted.description}${inputs.length > 0 ? ` ${inputs.join(" ")}.` : ""}`,
      "Connect it to the system your team already uses for this. Let the agent ask the person before it books, sends or spends anything.",
      ...rest,
    ],
  };
}

/**
 * What a coding agent gets: the very definition the test replayed, what the
 * test measured, and what to do when there is no system to connect it to. Null
 * before the draft. Deterministic: no model writes it.
 */
export function abilityPrompt(input: AbilityFixInput, claim: string): string | null {
  const { row, tool: drafted, test } = input;
  if (!drafted) return null;
  const { name, description, parameters } = drafted;
  return [
    `Ratel found a change that would make this agent better: ${abilityFixTitle(row)}.`,
    "",
    "## Problem",
    `- ${claim}`,
    "",
    "## Change",
    test
      ? "Add this tool. It is the definition Ratel tested, in JSON Schema:"
      : "Add this tool. Its definition, in JSON Schema:",
    "```json",
    JSON.stringify({ name, description, inputSchema: parameters }, null, 1),
    "```",
    "- Connect it to the system the team already uses for this. Never return a made-up result.",
    "- When a call books, sends, changes or spends something, the agent first asks the person to confirm.",
    "- Return what was done, with its id, or an error that says what to correct.",
    "- With no such system, or when the agent must not do this: build no tool. Say in the agent's instructions that it cannot do it, and who can.",
    ...(test
      ? [
          "",
          "## Tested on past runs",
          `Ratel replayed ${test.refused + test.good} past runs. ${testText(test)} The tool's answers were simulated, so the connection to the real system is not tested yet.`,
        ]
      : []),
    "",
    "## How to check",
    `${row.suggestion.watch} It should drop after the change.`,
  ].join("\n");
}

/** The steps for a tool that does not exist yet: find what it connects to first, and never fake it. */
export const ABILITY_AGENT_STEPS: readonly string[] = [
  "Find where this agent's tools are defined, and the system that can do this: a client, an API or a service this codebase already uses.",
  "If you find no such system, stop and ask the user which one to use. Do not build a stand-in.",
  "Fit the definition to that system. Tell the user about each input you add, drop or rename.",
  "Add the tool the way the other tools are added, and change nothing else.",
  "Test it on a test account or with the call mocked, never with a real booking or payment.",
  "Tell the user what you changed, in which files, and how to check it.",
  "Once it ships, the user marks the fix applied in Ratel, and Ratel measures the effect.",
];

/** The rows that name a tool to build, with the sessions behind each. */
export function abilityFixInputs(
  rows: readonly MissingAbilityRow[],
  grouped: AbilityGroups,
  idOf: (key: string) => string,
): AbilityFixInput[] {
  const groups = new Map(grouped.groups.map((group) => [idOf(group.key), group]));
  return rows.flatMap((row): AbilityFixInput[] => {
    const group = groups.get(row.id);
    if (!group || !abilityFixable(row)) return [];
    return [
      {
        row,
        sessionIds: [...new Set(group.tasks.map((task) => task.sessionId))].slice(0, SESSIONS),
        firstSeenAt: (group.tasks.at(-1)?.endedAt ?? group.lastSeenAt).toISOString(),
      },
    ];
  });
}

export const abilityFixTitle = (row: Pick<MissingAbilityRow, "ability">): string =>
  tool(row.ability ?? "do what people ask for");

/** The problem's general name, as "Hallucinations" is one: the fix's title says which tool. */
const MISSING_TOOL = "Missing tool";

/** The issue the fix resolves, as Fixes lists it. */
export function abilityIssueRef(projectId: string, input: AbilityFixInput): FixIssueRef {
  const { row } = input;
  return {
    id: row.id,
    kind: row.kind,
    title: MISSING_TOOL,
    claim: `The agent refused ${count(row.tasks, "request", "requests")} because it cannot ${row.ability}.`,
    cost: "",
    figure: {
      display: row.tasks.toLocaleString("en-US"),
      caption: row.tasks === 1 ? "refused request" : "refused requests",
    },
    problemId: row.id,
    sessions: input.sessionIds.map((id) => ({ id, href: sessionReplayHref(projectId, id) })),
    href: healthPeekHref(projectId, ABILITY_FIX_DAYS, row.id),
  };
}

/** Where each listed ability's Fix button leads, by issue id: the same fix Fixes lists. */
export function abilityFixLinks(projectId: string, rows: readonly MissingAbilityRow[]) {
  return Object.fromEntries(
    rows.filter(abilityFixable).map((row) => {
      const fixId = abilityFixId(row.id);
      return [
        row.id,
        {
          fixId,
          href: fixHref(projectId, { peek: fixId }),
          title: abilityFixTitle(row),
          group: "tools" as const,
          action: "Fix",
        },
      ];
    }),
  );
}
