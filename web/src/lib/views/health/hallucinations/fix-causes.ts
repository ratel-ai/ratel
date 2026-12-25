import { errorHint } from "@/lib/readings/trace-problems/hints";
import { toolName } from "@/lib/readings/trace-signals/hallucinations/action-class";
import {
  type ContentCall,
  dateMismatch,
  idsIn,
  namedRecords,
  nearMiss,
  type TurnContent,
} from "@/lib/readings/trace-signals/hallucinations/content-rules";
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

/** A record's id and the tool that lists it, by its name in lower case. */
export type RecordNames = ReadonlyMap<string, { id: string; tool: string }>;

/** The records every conversation's results list, by name; a name with two ids says nothing and is left out. */
export function recordNames(contents: Iterable<TurnContent>): RecordNames {
  const out = new Map<string, { id: string; tool: string }>();
  const twice = new Set<string>();
  for (const content of contents)
    for (const call of content.calls)
      for (const [name, id] of namedRecords([call.result])) {
        const seen = out.get(name);
        if (seen && seen.id !== id) twice.add(name);
        else if (!seen) out.set(name, { id, tool: call.name });
      }
  for (const name of twice) out.delete(name);
  return out;
}

const MAX_QUOTE = 160;
export const quoted = (text: string): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > MAX_QUOTE ? `${line.slice(0, MAX_QUOTE - 1)}…` : line;
};

const prefixOf = (id: string): string => id.slice(0, id.indexOf("-"));

/** A call's plain arguments: text, numbers and yes/no, by name. */
const scalars = (call: ContentCall): Map<string, string> =>
  new Map(
    call.args && typeof call.args === "object" && !Array.isArray(call.args)
      ? Object.entries(call.args).flatMap(([key, value]): [string, string][] =>
          ["string", "number", "boolean"].includes(typeof value) ? [[key, String(value)]] : [],
        )
      : [],
  );

const idOf = (value: string): string | null => {
  const ids = idsIn(value);
  return ids.length === 1 ? ids[0]! : null;
};

interface Changed {
  tool: string;
  argument: string;
  from: string;
  to: string;
}

/** The one argument both calls sent with a different value; null when none or several did. */
function oneChange(before: ContentCall, after: ContentCall): Changed | null {
  const was = scalars(before);
  const changed = [...scalars(after)].filter(([key, to]) => was.has(key) && was.get(key) !== to);
  const [only] = changed;
  return only && changed.length === 1
    ? { tool: before.name, argument: only[0], from: was.get(only[0])!, to: only[1] }
    : null;
}

/** What the agent did differently once the person corrected it: the first tool it called again with one other value. */
function correction(content: TurnContent, next: TurnContent): Changed | null {
  // A model with memory sends the earlier calls again: they are not the correction.
  let own = 0;
  while (
    own < content.calls.length &&
    JSON.stringify(next.calls[own]) === JSON.stringify(content.calls[own])
  )
    own += 1;
  for (const after of next.calls.slice(own)) {
    const before = content.calls.findLast((call) => toolName(call.name) === toolName(after.name));
    if (!before) continue;
    const same = JSON.stringify(before.args) === JSON.stringify(after.args);
    if (!same) return oneChange(before, after);
  }
  return null;
}

const sent = (change: Changed): string => `${change.argument}: ${quoted(change.from)}`;
const should = (change: Changed): string => `${change.argument}: ${quoted(change.to)}`;

/** An id sent that is one slip away from the one the person wrote, which no call sent. */
function mistyped(content: TurnContent): Cause | null {
  const asked = idsIn(content.ask);
  const used = new Set(content.calls.flatMap((call) => idsIn(call.args)));
  for (const call of content.calls)
    for (const [argument, value] of scalars(call)) {
      const id = idOf(value);
      if (id === null || asked.includes(id)) continue;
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
  const ask = content.ask.toLowerCase();
  const named = [...names].filter(([name]) => ask.includes(name));
  const [only] = named;
  if (!only || named.length !== 1) return null;
  const [, { id: want, tool: lister }] = only;
  if (content.calls.some((call) => idsIn(call.args).includes(want))) return null;
  for (const call of content.calls)
    for (const [argument, value] of scalars(call)) {
      const id = idOf(value);
      if (id !== null && prefixOf(id) === prefixOf(want))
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
    const record = [...names.values()].find((one) => one.id === to);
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

/** The retry that worked, after another tool gave the id: the lookup the first call needed. */
function lookupCause(finding: PageFinding, evidence: FindingEvidence): Cause | null {
  const tool = catalogEntryOf(finding.toolId).id;
  const later = evidence.steps.filter((step) => step.ordinal > finding.stepOrdinal);
  const again = later.findIndex((step) => step.tool === finding.toolId && step.ok);
  const lookup = later
    .slice(0, Math.max(0, again))
    .findLast((step) => step.ok && step.tool !== null && step.tool !== finding.toolId);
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
        got: `${tool} failed ("${quoted(error)}") and the reply says it is done`,
        want: `the reply says that ${tool} failed, or ${tool} works`,
      };
    case "value_not_allowed":
      if (!error) return null;
      return {
        ...plain,
        type: "value_not_listed",
        argument: errorHint(error)?.argument ?? null,
        got: `${tool} answered "${quoted(error)}"`,
        want: `${tool} gets one of the values it accepts`,
      };
    case "tool_rerouted":
    case "tool_action_changed": {
      const asked = finding.requestedToolId;
      if (!asked) return null;
      const other = finding.kind === "tool_action_changed";
      return {
        ...plain,
        type: other ? "other_action" : "other_name",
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
