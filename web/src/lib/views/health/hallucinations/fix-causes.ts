import { errorHint } from "@/lib/readings/trace-problems/hints";
import {
  actionClassOf,
  sameJob,
  toolName,
} from "@/lib/readings/trace-signals/hallucinations/action-class";
import {
  dateMismatch,
  garbledId,
  idInstead,
  idsIn,
  type NamedRecord,
  namedRecords,
  nearMiss,
  ofThisTurn,
  recordNamed,
  type TurnContent,
  unsourcedIds,
} from "@/lib/readings/trace-signals/hallucinations/content-rules";
import {
  type Changed,
  correction,
  oneChange,
  scalars,
} from "@/lib/readings/trace-signals/hallucinations/corrections";
import { catalogEntryOf } from "@/lib/readings/trace-signals/self-corrections/issues";
import type { PageFinding } from "@/lib/views/health/hallucinations/page-model";

/**
 * Why one hallucination happened, as far as its trace proves it (pure): the
 * argument that was wrong and what it should have been, the lookup that got
 * the right id, the date the tool really returned. Null when the trace does
 * not prove a cause: a fix is never said from the kind alone.
 */

export type CauseType =
  | "mistyped_id"
  | "wrong_record"
  | "wrong_value"
  | "lookup_first"
  | "date_not_returned"
  | "id_not_returned"
  | "claim_after_error"
  | "value_not_listed"
  | "other_name"
  | "other_action"
  | "missing_tool";

export interface Cause {
  type: CauseType;
  /** The tool to change, by its name. */
  tool: string;
  /** The argument that was wrong; null when the trace does not name it. */
  argument: string | null;
  /** What makes two causes of one tool different: the right value, or the name asked for. */
  value: string | null;
  /** Another tool the fix uses: the one that has the id, or the one the agent went on with. */
  helper: string | null;
  /** Whether the error says that the argument was not sent, and not that its value was refused. */
  missing?: boolean;
  /** The values the error said it takes, as one text; absent when it lists none. */
  listed?: string | null;
  /** The runtime did something the agent did not ask for: a tool that writes ran for another action. */
  acted?: boolean;
  /** What happened, and what should have, in this conversation. */
  got: string;
  want: string;
}

export interface TurnStep {
  ordinal: number;
  /** The tool as a node id; null for a step that is not a call. */
  tool: string | null;
  ok: boolean;
}

/** What one finding's turn holds beside the finding. */
export interface FindingEvidence {
  steps: readonly TurnStep[];
  /** The conversation; null where none was captured. */
  content: TurnContent | null;
  /** The next turn of the same conversation, where the person answers. */
  next: TurnContent | null;
  /** The failed call's error, in words. */
  error: string | null;
}

/** Every record a tool lists, with the tool that lists it. */
export type RecordNames = ReadonlyArray<NamedRecord & { tool: string }>;

/** The records every conversation's results list, once each. */
export function recordNames(contents: Iterable<TurnContent>): RecordNames {
  const out = new Map<string, NamedRecord & { tool: string }>();
  for (const content of contents)
    for (const call of content.calls)
      for (const record of namedRecords([call.result])) {
        const key = `${record.name}\u0000${record.id}`;
        if (!out.has(key)) out.set(key, { ...record, tool: call.name });
      }
  return [...out.values()];
}

const MAX_QUOTE = 160;
export const quoted = (text: string): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > MAX_QUOTE ? `${line.slice(0, MAX_QUOTE - 1)}…` : line;
};

/** An error that says an argument was not sent. */
const MISSING =
  /\b(?:required|missing|mandatory|not provided|undefined)\b|\b(?:must not|cannot|can't) be (?:empty|blank|null)\b/i;

const prefixOf = (id: string): string => id.slice(0, id.indexOf("-"));

const idOf = (value: string): string | null => {
  const ids = idsIn(value);
  return ids.length === 1 ? ids[0]! : null;
};

const sent = (change: Changed): string => `${change.argument}: ${quoted(change.from)}`;
const should = (change: Changed): string => `${change.argument}: ${quoted(change.to)}`;

/** An id sent that is one slip away from the one the person wrote, which no call sent. */
function mistyped(content: TurnContent): Cause | null {
  const asked = idsIn(content.ask);
  const named = new Set([...asked, ...content.asks.flatMap(idsIn)]);
  const used = new Set(content.calls.flatMap((call) => idsIn(call.args)));
  for (const call of content.calls.filter((_, i) => ofThisTurn(content, i)))
    for (const [argument, value] of scalars(call)) {
      const id = idOf(value);
      if (id === null || named.has(id)) continue;
      const want = asked.find((one) => !used.has(one) && nearMiss(one, id));
      if (want) return idCause("mistyped_id", { tool: call.name, argument, from: id, to: want });
    }
  return null;
}

const idCause = (
  type: "mistyped_id" | "wrong_record",
  change: Changed,
  helper: string | null = null,
): Cause => ({
  type,
  tool: change.tool,
  argument: change.argument,
  value: null,
  helper,
  got: sent(change),
  want: should(change),
});

/** The person named one record, and no call sent its id but one sent another of its kind. */
function otherRecord(content: TurnContent, names: RecordNames): Cause | null {
  const record = recordNamed(content.ask, names);
  if (!record) return null;
  const { id: want, tool: lister } = record;
  // The person wrote the id that was sent too: the name may be another word of the request.
  const asked = idsIn(content.ask);
  if (content.calls.some((call) => idsIn(call.args).includes(want))) return null;
  for (const call of content.calls.filter((_, i) => ofThisTurn(content, i)))
    for (const [argument, value] of scalars(call)) {
      const id = idOf(value);
      if (id !== null && !asked.includes(id) && prefixOf(id) === prefixOf(want))
        return idCause(
          "wrong_record",
          { tool: call.name, argument, from: id, to: want },
          toolName(lister) === toolName(call.name) ? null : lister,
        );
    }
  return null;
}

function correctedCause(
  content: TurnContent,
  next: TurnContent | null,
  names: RecordNames,
): Cause | null {
  const change = next ? correction(content, next) : null;
  if (!change) return null;
  const from = idOf(change.from);
  const to = idOf(change.to);
  if (from && to) {
    if (nearMiss(from, to) && idsIn(content.ask).includes(to))
      return idCause("mistyped_id", change);
    const record = names.find((one) => one.id === to);
    return record
      ? idCause(
          "wrong_record",
          change,
          toolName(record.tool) === toolName(change.tool) ? null : record.tool,
        )
      : null;
  }
  return {
    type: "wrong_value",
    tool: change.tool,
    argument: change.argument,
    value: change.to,
    helper: null,
    got: sent(change),
    want: should(change),
  };
}

/** Whether a tool can be the lookup: it reads. A name that doesn't say so counts only where the conversation proves the id. */
function looksUp(tool: string, proven: boolean): boolean {
  const action = actionClassOf(tool);
  return action === "read" || (action === null && proven);
}

/** The retry that worked, after another tool gave the id: the lookup the first call needed. */
function lookupCause(finding: PageFinding, evidence: FindingEvidence): Cause | null {
  const tool = catalogEntryOf(finding.toolId).id;
  const later = evidence.steps.filter((step) => step.ordinal > finding.stepOrdinal);
  const again = later.findIndex((step) => step.tool === finding.toolId && step.ok);
  const lookup = later
    .slice(0, Math.max(0, again))
    .findLast(
      (step) =>
        step.ok &&
        step.tool !== null &&
        step.tool !== finding.toolId &&
        looksUp(step.tool, evidence.content !== null),
    );
  if (!lookup?.tool) return null;
  const helper = catalogEntryOf(lookup.tool).id;
  const calls = evidence.content?.calls.filter((call) => toolName(call.name) === toolName(tool));
  const [first, last] = [calls?.[0], calls?.at(-1)];
  if (evidence.content) {
    // Where the conversation says so, the id that worked must be one the lookup returned.
    const change = first && last && first !== last ? oneChange(first, last) : null;
    const gave = evidence.content.calls.some(
      (call) =>
        toolName(call.name) === toolName(helper) &&
        change !== null &&
        (call.result ?? "").includes(change.to),
    );
    return change && gave
      ? {
          type: "lookup_first",
          tool,
          argument: change.argument,
          value: null,
          helper,
          got: `${sent(change)}, which does not exist`,
          want: `${should(change)}, from ${helper}`,
        }
      : null;
  }
  return {
    type: "lookup_first",
    tool,
    argument: null,
    value: null,
    helper,
    got: `${tool} did not find the record`,
    want: `${helper} runs first, then ${tool} works`,
  };
}

/**
 * The values an error says a tool takes ("one of: open, closed", "Available: To Do, Done"), sorted
 * and joined, so two errors with the same list compare equal; null when it lists fewer than two.
 */
export function listedValues(error: string): string | null {
  const list = error.match(
    /\b(?:one of|available|allowed|accepted|valid|supported|expected|options|choices)\b[^:.;\n]{0,40}:\s*(.+)/i,
  )?.[1];
  if (!list) return null;
  const values = list
    .split(/\.(?:\s|$)/)[0]!
    .split(/\s*(?:,|\||\bor\b|\band\b)\s*/)
    .map((value) => value.replace(/^[\s"'`[({]+|[\s"'`\]})]+$/g, ""))
    .filter(Boolean);
  return values.length < 2 ? null : [...new Set(values)].sort().join(", ");
}

/** The cause of one finding, or null when its trace does not prove one. */
export function causeOf(
  finding: PageFinding,
  evidence: FindingEvidence,
  names: RecordNames,
): Cause | null {
  const { content, next, error } = evidence;
  const tool = catalogEntryOf(finding.toolId).id;
  const plain = { tool, argument: null, value: null, helper: null };
  switch (finding.kind) {
    case "wrong_reference":
      return content
        ? (mistyped(content) ?? otherRecord(content, names) ?? correctedCause(content, next, names))
        : null;
    case "reply_contradicts_result": {
      if (!content) return null;
      const id = finding.evidence === "id_differs" ? garbledId(content) : null;
      if (id)
        return {
          ...plain,
          type: "id_not_returned",
          tool: id.tool,
          got: `the reply says "${id.said}"`,
          want: `the reply says "${id.returned}", as ${id.tool} returned`,
        };
      const [unsourced] = finding.evidence === "id_not_returned" ? unsourcedIds(content) : [];
      if (unsourced) {
        const instead = idInstead(content, unsourced);
        return {
          ...plain,
          type: "id_not_returned",
          tool: instead?.tool ?? tool,
          got: `the reply says "${unsourced}", which no tool returned`,
          want: instead
            ? `the reply says "${instead.id}", as ${instead.tool} returned`
            : `the reply leaves out "${unsourced}"`,
        };
      }
      const date = finding.evidence === "date_differs" ? dateMismatch(content) : null;
      const from = date ? content.calls[date.callIndex] : undefined;
      if (date && from)
        return {
          ...plain,
          type: "date_not_returned",
          tool: from.name,
          got: `the reply says "${date.said}"`,
          want: `the reply says "${date.returned}", as ${from.name} returned`,
        };
      return otherRecord(content, names);
    }
    case "corrected_by_person":
    case "done_but_person_says_not":
      return content ? correctedCause(content, next, names) : null;
    case "unknown_reference":
      return lookupCause(finding, evidence);
    case "claimed_done_after_failure":
      if (!error) return null;
      return {
        ...plain,
        type: "claim_after_error",
        argument: errorHint(error)?.argument ?? null,
        missing: MISSING.test(error),
        got: `${tool} failed ("${quoted(error)}") and the reply says it is done`,
        want: `the reply says that ${tool} failed, or ${tool} works`,
      };
    case "value_not_allowed":
      if (!error) return null;
      return {
        ...plain,
        type: "value_not_listed",
        listed: listedValues(error),
        argument: errorHint(error)?.argument ?? null,
        got: `${tool} answered "${quoted(error)}"`,
        want: `${tool} gets one of the values it accepts`,
      };
    case "tool_rerouted":
    case "tool_action_changed": {
      const asked = finding.requestedToolId;
      if (!asked) return null;
      const changed = finding.kind === "tool_action_changed";
      // A new name for the tool that ran is right only when it does what was asked, and an error
      // only when it does not: names that do not say prove neither.
      const same = changed ? false : sameJob(asked, finding.toolId);
      if (same === null) return null;
      const other = !same;
      return {
        ...plain,
        type: other ? "other_action" : "other_name",
        acted: changed && !["read", null].includes(actionClassOf(finding.toolId)),
        value: asked,
        got: `the agent asked for ${asked}, and ${tool} ran`,
        want: other ? `${asked} fails, and ${tool} does not run` : `the agent asks for ${tool}`,
      };
    }
    case "unknown_tool": {
      const went = evidence.steps.find(
        (step) =>
          step.ordinal > finding.stepOrdinal &&
          step.ok &&
          step.tool &&
          step.tool !== finding.toolId,
      )?.tool;
      return {
        ...plain,
        type: "missing_tool",
        helper: went ? catalogEntryOf(went).id : null,
        got: `the agent called ${tool}, which does not exist`,
        want: `no call to ${tool}`,
      };
    }
    default:
      return null;
  }
}
