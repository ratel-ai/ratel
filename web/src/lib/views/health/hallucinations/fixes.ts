import { type HallucinationKind, kindOf } from "@/lib/readings/trace-signals/hallucinations/kinds";
import { catalogEntryOf } from "@/lib/readings/trace-signals/self-corrections/issues";
import type { WindowDays } from "@/lib/readings/trace-signals/view";
import { type SessionSuggestion, sessionFixPrompt } from "@/lib/views/fixes/session-suggestions";
import type { KindExample, PageFinding } from "@/lib/views/health/hallucinations/page-model";

/**
 * What to change so a hallucination stops, by rule (pure): one fix per tool
 * and kind, for the kinds whose trace names both the tool and the change. The
 * other kinds (another record than the one asked for, an answer against its
 * tools, work said done) have a different cause each time, so they get no fix
 * here rather than a guess.
 *
 * A fix needs the same issue on the same tool in several conversations: one
 * can be chance. The most frequent comes first.
 */

/** Conversations the same issue must show in before a fix is said. */
export const FIX_MIN_SESSIONS = 3;
/** Calls shown as the proof of a fix, each from a conversation of its own. */
export const FIX_EXAMPLES = 3;

const FIXABLE_KINDS = [
  "unknown_tool",
  "tool_rerouted",
  "tool_action_changed",
  "unknown_reference",
  "value_not_allowed",
] as const satisfies readonly HallucinationKind[];
export type FixableKind = (typeof FIXABLE_KINDS)[number];

export const fixableKind = (value: string): FixableKind | null => {
  const kind = kindOf(value);
  return FIXABLE_KINDS.find((known) => known === kind) ?? null;
};

export interface FixRow {
  kind: FixableKind;
  toolId: string;
  /** The name the agent asked for, on a reroute. */
  requestedToolId: string | null;
  occurrences: number;
  sessions: number;
  examples: KindExample[];
}

export function fixRows(findings: readonly PageFinding[]): FixRow[] {
  const byFix = new Map<string, { kind: FixableKind; of: PageFinding[] }>();
  for (const finding of findings) {
    const kind = fixableKind(finding.kind);
    if (kind === null) continue;
    const key = JSON.stringify([kind, finding.requestedToolId, finding.toolId]);
    const seen = byFix.get(key);
    if (seen) seen.of.push(finding);
    else byFix.set(key, { kind, of: [finding] });
  }
  return [...byFix.entries()]
    .map(([key, { kind, of }]) => {
      const newest = [...of].sort(
        (a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || a.id.localeCompare(b.id),
      );
      // The newest of each conversation.
      const bySession = new Map<string, PageFinding>();
      for (const finding of newest)
        if (!bySession.has(finding.sessionId)) bySession.set(finding.sessionId, finding);
      const row: FixRow = {
        kind,
        toolId: of[0]!.toolId,
        requestedToolId: of[0]!.requestedToolId,
        occurrences: of.length,
        sessions: bySession.size,
        examples: [...bySession.values()].slice(0, FIX_EXAMPLES).map((finding) => ({
          turnId: finding.turnId,
          eventId: finding.eventId,
          occurredAt: finding.occurredAt.toISOString(),
        })),
      };
      return { key, row };
    })
    .filter(({ row }) => row.sessions >= FIX_MIN_SESSIONS)
    .sort((a, b) => b.row.occurrences - a.row.occurrences || a.key.localeCompare(b.key))
    .map(({ row }) => row);
}

export interface FixWords {
  /** What goes wrong, in one line. */
  title: string;
  /** What to change, in one or two sentences. */
  fix: string;
  /** What the trace cannot tell about it; null when nothing. */
  note: string | null;
  /** The fix for the customer's own coding agent. */
  prompt: string;
}

type Change = Pick<SessionSuggestion, "steps" | "rule" | "undo"> & {
  title: string;
  what: string;
};

function changeOf(row: FixRow): Change {
  const tool = catalogEntryOf(row.toolId).id;
  const asked = row.requestedToolId ?? "another name";
  switch (row.kind) {
    case "value_not_allowed":
      return {
        title: `${tool} gets values it doesn't accept`,
        what: `List the allowed values in the input schema of ${tool}.`,
        steps: [
          `Find the argument that ${tool} checks against a fixed list, and take the values from the tool's own code.`,
          "Declare them as an enum on that argument in the input schema, and say in its description when to use each.",
          "If the values differ per customer or project, do not write them into the schema: name the tool that lists them in the argument's description, or add one.",
        ],
        rule: "An agent guesses a value when the schema only says it is a string. The list has to be where the agent reads it, before the call.",
        undo: "Remove the enum and the description you added; calls that worked before still work.",
      };
    case "tool_rerouted":
      return {
        title: `Agents call ${asked}, but the tool is named ${tool}`,
        what: `Add ${asked} as an alias of ${tool}, or use one name everywhere.`,
        steps: [
          `Look for ${asked} in the prompts, the skills and the other tools' descriptions, and write ${tool} instead.`,
          `If nothing there says ${asked}, agents expect that name: register it as an alias of ${tool}, or rename the tool.`,
          "Check first that both names mean the same action on the same data.",
        ],
        rule: "When agents keep asking for a tool by another name, the name they read or expect is not the tool's. One name in every place stops the guess.",
        undo: "Remove the alias or put the old name back; the tool itself does not change.",
      };
    case "tool_action_changed":
      return {
        title: `Agents call ${asked}, and ${tool} runs, which does something else`,
        what: `Stop running ${tool} when the agent asks for ${asked}. Return an error that names the closest tools.`,
        steps: [
          `Find where the runtime maps ${asked} to ${tool}, and make it fail with "no such tool", with the closest real names.`,
          `Do not add ${asked} as an alias: the two names do different things, so a read could become a write.`,
          `Look for ${asked} in the prompts and the skills, and write the tool that really does it.`,
        ],
        rule: "A wrong name that runs another action can change data nobody asked to change. An error lets the agent pick again.",
        undo: "Put the old name mapping back.",
      };
    case "unknown_tool":
      return {
        title: `Agents call ${tool}, which doesn't exist`,
        what: `Remove ${tool} from the prompt and the skills. If people need what it would do, build it.`,
        steps: [
          `Look for ${tool} in the prompts, the skills and the other tools' descriptions, and write the tool that does that job instead.`,
          `If no tool does that job, build ${tool}, or say in the instructions that the agent cannot do it.`,
          "Make the error for an unknown tool name the closest real tools.",
        ],
        rule: "An agent calls a tool that is not there when something it reads names it, or when the job has no tool.",
        undo: "Put the old text back, or remove the new tool from the catalog.",
      };
    case "unknown_reference":
      return {
        title: `${tool} is asked for records that don't exist`,
        what: `Say in the description of ${tool} where its IDs come from. When a record isn't found, return the closest matches.`,
        steps: [
          `Name the tool that lists or searches these records in the description of ${tool}, and say to call it first when the ID is not known.`,
          "When the record is not found, return the closest matches, or the name of the tool that lists them. Only show records this caller may see.",
          "Accept a name as well as an ID where you can.",
        ],
        rule: "An agent that has to guess an ID guesses wrong. The tool should say where the ID comes from.",
        undo: "Put the old description and the old error text back.",
      };
  }
}

const TYPED_WRONG =
  "This project sends no conversation, so some of these IDs may have been typed wrong by the person, not made up by the agent.";

const times = (count: number, one: string): string =>
  `${count.toLocaleString("en-US")} ${one}${count === 1 ? "" : "s"}`;

/** "10 times in 8 conversations". */
export const fixCount = (row: Pick<FixRow, "occurrences" | "sessions">): string =>
  `${times(row.occurrences, "time")} in ${times(row.sessions, "conversation")}`;

export function fixWords(
  row: FixRow,
  context: { windowDays: WindowDays; toolContent: boolean },
): FixWords {
  const { title, what, ...change } = changeOf(row);
  const note = row.kind === "unknown_reference" && !context.toolContent ? TYPED_WRONG : null;
  const often = `${fixCount(row)} over the last ${times(context.windowDays, "day")}`;
  return {
    title,
    fix: what,
    note,
    prompt: sessionFixPrompt({
      title,
      claims: [`It happened ${often}.`, ...(note ? [note] : [])],
      tools: [
        ...(row.requestedToolId ? [`${row.requestedToolId} (asked for)`] : []),
        catalogEntryOf(row.toolId).id,
      ],
      suggestions: [{ what, ...change, watch: `This happened ${often}.`, basis: "kind" }],
    }),
  };
}
