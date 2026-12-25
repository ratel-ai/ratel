import { type HallucinationKind, kindOf } from "@/lib/readings/trace-signals/hallucinations/kinds";
import { catalogEntryOf } from "@/lib/readings/trace-signals/self-corrections/issues";
import type { WindowDays } from "@/lib/readings/trace-signals/view";
import { type SessionSuggestion, sessionFixPrompt } from "@/lib/views/fixes/session-suggestions";
import type { KindExample, PageFinding } from "@/lib/views/health/hallucinations/page-model";

/**
 * What to change so a hallucination stops, by rule (pure). Every finding has
 * a fix: one per kind and tool, and one per evidence where the evidence
 * changes what to do (a wrong date and a wrong place are two fixes).
 *
 * For the kinds in `TRACE_NAMES_CHANGE` the trace itself says what to change.
 * The others have more than one possible cause, so their fix is said as worth
 * testing. An issue seen in few conversations says so too: it can be chance.
 * The most frequent comes first.
 */

/** Conversations under which an issue may be chance, and its fix says so. */
export const FIX_SURE_SESSIONS = 3;
/** Calls shown as the proof of a fix, each from a conversation of its own. */
export const FIX_EXAMPLES = 3;

/** Kinds whose trace names both the tool and the change. */
const TRACE_NAMES_CHANGE: ReadonlySet<HallucinationKind> = new Set([
  "unknown_tool",
  "tool_rerouted",
  "tool_action_changed",
  "unknown_reference",
  "value_not_allowed",
]);

/** Kinds whose fix depends on what the finding rests on. */
const BY_EVIDENCE: ReadonlySet<HallucinationKind> = new Set([
  "wrong_reference",
  "reply_contradicts_result",
]);

export interface FixRow {
  kind: HallucinationKind;
  /** What the findings rest on, where it changes the fix; else null. */
  evidence: string | null;
  toolId: string;
  /** The name the agent asked for, on a reroute. */
  requestedToolId: string | null;
  occurrences: number;
  sessions: number;
  examples: KindExample[];
}

export function fixRows(findings: readonly PageFinding[]): FixRow[] {
  const byFix = new Map<
    string,
    { kind: HallucinationKind; evidence: string | null; of: PageFinding[] }
  >();
  for (const finding of findings) {
    const kind = kindOf(finding.kind);
    if (kind === null) continue;
    const evidence = BY_EVIDENCE.has(kind) ? finding.evidence : null;
    const key = JSON.stringify([kind, evidence, finding.requestedToolId, finding.toolId]);
    const seen = byFix.get(key);
    if (seen) seen.of.push(finding);
    else byFix.set(key, { kind, evidence, of: [finding] });
  }
  return [...byFix.entries()]
    .map(([key, { kind, evidence, of }]) => {
      const newest = [...of].sort(
        (a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || a.id.localeCompare(b.id),
      );
      // The newest of each conversation.
      const bySession = new Map<string, PageFinding>();
      for (const finding of newest)
        if (!bySession.has(finding.sessionId)) bySession.set(finding.sessionId, finding);
      const row: FixRow = {
        kind,
        evidence,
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
    .sort((a, b) => b.row.occurrences - a.row.occurrences || a.key.localeCompare(b.key))
    .map(({ row }) => row);
}

export interface FixWords {
  /** What goes wrong, in one line. */
  title: string;
  /** What to change, in one or two sentences. */
  fix: string;
  /** The trace does not prove this change is the one: try it and watch the count. */
  toTest: boolean;
  /** What the trace cannot tell about it. */
  notes: string[];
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
    case "wrong_reference":
      return wrongReferenceChange(row.evidence, tool);
    case "reply_contradicts_result":
      return contradictionChange(row.evidence, tool);
    case "corrected_by_person":
      return {
        title: `People correct the answer after ${tool}`,
        what: `Read what people corrected after ${tool}, and add the missing rule to the prompt or the tool's description.`,
        steps: [
          "Open the examples and read the person's next message: it says what was wrong.",
          `If the result of ${tool} was right and the agent misread it, name that field more clearly. If it lacked what the person asked for, return it.`,
          "If the person corrected a rule the agent could not know, write that rule in the prompt.",
        ],
        rule: "The person's correction names the mistake. Written where the agent reads it, the next person does not have to say it again.",
        undo: "Remove the rule you added, and put the old field names back.",
      };
    case "claimed_done_after_failure":
      return {
        title: `The agent says it's done after ${tool} failed`,
        what: `Tell the agent to say "done" only after ${tool} works, and to say what failed when it doesn't.`,
        steps: [
          `Add to the prompt: when ${tool} fails, say that the work is not done, and why.`,
          `Make the error of ${tool} say plainly that nothing was changed, and whether to try again.`,
          `If the agent should try again, say how many times before it tells the person.`,
        ],
        rule: "An agent reports the plan it had when the failure is easy to miss. The error has to say that nothing happened.",
        undo: "Remove the line from the prompt and put the old error text back.",
      };
    case "done_but_person_says_not":
      return {
        title: `The agent says it's done after ${tool}, and the person says it isn't`,
        what: `Have the agent check the result of ${tool} before it says "done".`,
        steps: [
          `Return the changed record from ${tool}, with its new state, not only "ok".`,
          "Add to the prompt: before saying it is done, compare that state with what the person asked for, and name what is still open.",
          `If ${tool} only starts the work, return "started" and not "done".`,
        ],
        rule: "A call that worked is not the same as the work the person asked for. The agent can only tell them apart when the result shows the new state.",
        undo: "Remove the line from the prompt; the extra fields in the result can stay.",
      };
  }
}

function wrongReferenceChange(evidence: string | null, tool: string): Change {
  if (evidence === "near_miss_of_asked")
    return {
      title: `The agent mistypes the ID it sends to ${tool}`,
      what: `Return the record's ID and name from ${tool}, and have the agent compare them with what the person asked for.`,
      steps: [
        `Put the ID and the name of the record first in the result of ${tool}.`,
        "Add to the prompt: copy IDs exactly as the person wrote them, and compare the returned ID before answering.",
        "Before a call that changes a record, show its ID and name to the person and ask.",
      ],
      rule: "Two swapped digits often give another real record, so the call works and nobody notices. The result has to show which record it is.",
      undo: "Remove the line from the prompt; the extra fields in the result can stay.",
    };
  if (evidence === "named_other_entity")
    return {
      title: `The agent sends ${tool} another record than the one the person named`,
      what: `Let ${tool} take a name, or have the agent look the name up first.`,
      steps: [
        `Accept the record's name in ${tool}, and find the ID inside the tool.`,
        `Or say in the description of ${tool} which tool turns a name into an ID, and to call it for each name the person gives.`,
        "When a name matches more than one record, return them all so the agent asks which one.",
      ],
      rule: "An agent keeps using the ID it already has. When the tool takes the name, there is no ID to mix up.",
      undo: "Remove the name argument or the line you added to the description.",
    };
  return {
    title: `The agent answers about another record than the one asked for, from ${tool}`,
    what: `When ${tool} doesn't return the record asked for, have the agent say so and not answer about another one.`,
    steps: [
      `Make ${tool} say when the ID asked for is not in its result, and do not return another record in its place without saying so.`,
      "Add to the prompt: answer only about the ID the person gave. If it is not in the result, say so.",
      "Return the ID next to each record, so the agent can tell them apart.",
    ],
    rule: "When the record asked for is missing, an agent answers with the closest one it has. The result has to say that it is missing.",
    undo: "Remove the line from the prompt and put the old result back.",
  };
}

function contradictionChange(evidence: string | null, tool: string): Change {
  if (evidence === "date_differs")
    return {
      title: `The agent gives another date than ${tool} returned`,
      what: `Return each date from ${tool} in full, with a name that says what it is, and have the agent copy it.`,
      steps: [
        `Return dates from ${tool} as weekday, day and month ("Tuesday 21 October"), so the agent has nothing to work out.`,
        "Name each date by what it means (delivery_date, install_date), and leave out the dates the answer doesn't need.",
        "Add to the prompt: copy dates from the result exactly, and never work out a weekday.",
      ],
      rule: "Agents get weekdays wrong and mix up dates that look the same. A date written in full only has to be copied.",
      undo: "Put the old date format and field names back.",
    };
  return {
    title: `The agent names a place or record nobody gave it, after ${tool}`,
    what: `Put the name of the record in every result of ${tool}, and have the agent use that name in its answer.`,
    steps: [
      `Return the name next to the ID in ${tool}: a bare ID leaves the agent to guess the name.`,
      "Return only the record asked for, or put each record's name on its own values.",
      "Add to the prompt: use the names in the result, and none from earlier in the conversation.",
    ],
    rule: "An agent fills in a name that the result leaves out, often one from earlier in the conversation.",
    undo: "Remove the line from the prompt; the extra field in the result can stay.",
  };
}

const TYPED_WRONG =
  "This project sends no conversation, so some of these IDs may have been typed wrong by the person, not made up by the agent.";

const TO_TEST =
  "The trace shows the problem but not its one cause: read the examples first, and test the change.";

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
  const toTest = !TRACE_NAMES_CHANGE.has(row.kind);
  const notes = [
    ...(row.kind === "unknown_reference" && !context.toolContent ? [TYPED_WRONG] : []),
    ...(row.sessions < FIX_SURE_SESSIONS
      ? [`Seen in only ${times(row.sessions, "conversation")}, so it may be chance.`]
      : []),
  ];
  const often = `${fixCount(row)} over the last ${times(context.windowDays, "day")}`;
  return {
    title,
    fix: what,
    toTest,
    notes,
    prompt: sessionFixPrompt({
      title,
      claims: [`It happened ${often}.`, ...notes, ...(toTest ? [TO_TEST] : [])],
      tools: [
        ...(row.requestedToolId ? [`${row.requestedToolId} (asked for)`] : []),
        catalogEntryOf(row.toolId).id,
      ],
      suggestions: [{ what, ...change, watch: `This happened ${often}.`, basis: "kind" }],
    }),
  };
}
