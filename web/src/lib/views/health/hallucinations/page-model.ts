import {
  GROUP_OF,
  HALLUCINATION_GROUPS,
  HALLUCINATION_KINDS,
  type HallucinationGroup,
  type HallucinationKind,
  kindOf,
} from "@/lib/readings/trace-signals/hallucinations/kinds";
import type { StoredAlias } from "@/lib/readings/trace-signals/hallucinations/run";
import type { WindowDays } from "@/lib/readings/trace-signals/view";
import type { FindingEvidence } from "@/lib/views/health/hallucinations/fix-causes";
import { buildFixes, type FixRow, type OpenRow } from "@/lib/views/health/hallucinations/fixes";
import type { HallucinationsQuery } from "@/lib/views/health/hallucinations/paths";
import type { ToolNameCheck } from "@/lib/views/health/hallucinations/tool-names";

/**
 * The Hallucinations page (pure): how often the agent made something up, the
 * groups by their share of all occurrences, and under each group its kinds
 * with the tools they happened on and where to see them in Traces.
 *
 * An occurrence is one finding (the tries of one streak are one). The rate is
 * the turns with at least one finding, of the window's closed turns. Shares
 * are of every occurrence in the window, so picking a group never changes
 * another group's share.
 */

/** Tools and examples listed per kind. */
export const KIND_TOOLS = 8;
export const KIND_EXAMPLES = 10;

export interface PageFinding {
  id: string;
  turnId: string;
  sessionId: string;
  stepOrdinal: number;
  eventId: string | null;
  kind: string;
  toolId: string;
  requestedToolId: string | null;
  /** What the finding rests on (`HALLUCINATION_EVIDENCE`). */
  evidence: string;
  repeats: number;
  worked: boolean;
  occurredAt: Date;
}

export interface KindTool {
  /** The tool that ran, and the one asked for when it differs. */
  toolId: string;
  requestedToolId: string | null;
  occurrences: number;
  /** Of those, the ones whose call still worked. */
  worked: number;
}

export interface KindExample {
  turnId: string;
  eventId: string | null;
  occurredAt: string;
}

export interface KindRow {
  kind: HallucinationKind;
  group: HallucinationGroup;
  occurrences: number;
  /** Of every occurrence in the window. */
  share: number;
  turns: number;
  sessions: number;
  /** Calls the occurrences cover: tries count. */
  calls: number;
  lastSeen: string;
  tools: KindTool[];
  moreTools: number;
  /** The newest occurrences, to open in Traces. */
  examples: KindExample[];
}

export interface GroupRow {
  group: HallucinationGroup;
  occurrences: number;
  share: number;
  turns: number;
  sessions: number;
  lastSeen: string | null;
  kinds: KindRow[];
  /** Why this group's rules had nothing to read in the window; null when it was checked. */
  unchecked: string | null;
}

/** What the window held for the rules to read (`page-queries.ts`, `loadCoverage`). */
export interface PageCoverage {
  requestedToolIds: boolean;
  errorText: boolean;
  replies: boolean;
  /** A model read turns in the window (the outcome reading's questions, `model_version`). */
  modelReads: boolean;
  /** The conversation with the calls' arguments and results (`events.payload.messages` with a tool message). */
  toolContent: boolean;
}

/** Why a group could not be checked with what the project sends; null when it could. */
export function uncheckedReason(group: HallucinationGroup, coverage: PageCoverage): string | null {
  switch (group) {
    case "tool":
      return coverage.requestedToolIds || coverage.errorText
        ? null
        : "This project sends neither the tool name the agent asked for nor the text of its errors.";
    case "input":
      return coverage.errorText || coverage.toolContent
        ? null
        : "This project's errors carry no text, only their type.";
    case "answer":
      return coverage.toolContent || coverage.replies
        ? null
        : "This project sends no conversation, so an answer cannot be compared with what its tools returned.";
    case "completion":
      return coverage.replies
        ? null
        : "This project sends no agent replies, so no claim that work was done can be read.";
  }
}

/**
 * Kinds whose group was checked but which need more than the group's rules, with why they were
 * not: `done_but_person_says_not` stands on the outcome reading's model answer that a reply over
 * a failed trace says the work is done (`outcomes/fusion.ts`, cause `false_success`), so without
 * a model reading replies it cannot be found; `wrong_reference` and `reply_contradicts_result`
 * read the conversation with the calls' arguments and results (`content-rules.ts`), so without it
 * they cannot be found.
 */
export function uncheckedKinds(
  coverage: PageCoverage,
  findings: readonly PageFinding[],
): Array<{ kind: HallucinationKind; reason: string }> {
  const found = (kind: HallucinationKind) => findings.some((finding) => finding.kind === kind);
  const out: Array<{ kind: HallucinationKind; reason: string }> = [];
  if (!coverage.modelReads && coverage.replies && !found("done_but_person_says_not"))
    out.push({
      kind: "done_but_person_says_not",
      reason:
        "No model reads this project's replies, so a reply a model reads as done over a failure is not checked.",
    });
  if (!coverage.toolContent) {
    const reason =
      "This project sends no tool arguments or results, so the record a call used and the answer cannot be compared with what was asked and returned.";
    for (const kind of ["wrong_reference", "reply_contradicts_result"] as const)
      if (!found(kind)) out.push({ kind, reason });
    if (!found("unknown_reference"))
      out.push({
        kind: "unknown_reference",
        reason:
          "This project sends no tool arguments or results, so a record that was not found cannot be told from one the person mistyped.",
      });
  }
  return out;
}

/** How many of the newest turns carry the agent's reply in words (`page-queries.ts`, `loadReplyShare`). */
export interface ReplyShare {
  turns: number;
  withReply: number;
}

export interface HallucinationsPageInput {
  /** The tools that worked in the window; read for the fixes that name a tool. */
  tools?: ReadonlyArray<{ name: string; calls: number }>;
  /** Read only when nothing was found; null when it was not. */
  replyShare?: ReplyShare | null;
  projectId: string;
  windowDays: WindowDays;
  findings: readonly PageFinding[];
  /** Closed turns that ended in the window. */
  turns: number;
  /** When the reading last ran in full; null when it never has. */
  lastReadAt: Date | null;
  /** When a newer run ran out of time before the reading was done; null when none did. */
  partialAt?: Date | null;
  capped: boolean;
  /** What the window held to read. Absent: everything (every group checked). */
  coverage?: PageCoverage;
  /** What each finding's trace holds, by finding id (`fix-evidence.ts`); null when it could not be read. */
  evidence?: ReadonlyMap<string, FindingEvidence> | null;
  /** Names the last reading took for aliases, not findings. */
  aliases?: readonly StoredAlias[];
  /** The tool check by name, loaded only where the rules have nothing to read for tools. */
  toolNames?: ToolNameCheck | null;
}

export interface HallucinationsPageModel {
  projectId: string;
  windowDays: WindowDays;
  /** `not_read`: the reading has not run for this project yet. `empty`: no turns in the window. */
  state: "ready" | "empty" | "not_read" | "unavailable";
  query: HallucinationsQuery;
  totals: { turns: number; turnsAffected: number; rate: number | null; occurrences: number };
  /** Every group, in their fixed order; one with no occurrence has no kinds. */
  groups: GroupRow[];
  /** What to change, one per cause the traces prove (`fixes.ts`). */
  fixes: FixRow[];
  /** The findings with no fix yet, and why. */
  open: OpenRow[];
  /** Whether the traces the fixes rest on could be read. */
  fixesRead: boolean;
  /** The findings the fixes were read from, when it is only the newest; else null. */
  fixesOf: number | null;
  /** Kinds of a checked group that could not be checked, with why (`uncheckedKinds`). */
  uncheckedKinds: Array<{ kind: HallucinationKind; reason: string }>;
  lastReadAt: string | null;
  /** A newer run ran out of time before the reading was done: the rows are the last full check's. */
  partialAt: string | null;
  capped: boolean;
  /** Names the runtime steadily maps to a tool: left out of the findings as naming mismatches. */
  aliases: StoredAlias[];
  /** How tools were checked when the rules had nothing to read: by name. Null: the rules checked them, or nothing could. */
  toolNames: ToolNameCheck | null;
  /** How many turns carried a reply to check, when nothing was found. */
  replyShare: ReplyShare | null;
}

const share = (part: number, whole: number): number => (whole === 0 ? 0 : part / whole);
const latest = (findings: readonly PageFinding[]): Date | null =>
  findings.reduce<Date | null>(
    (last, finding) => (last === null || finding.occurredAt > last ? finding.occurredAt : last),
    null,
  );
const distinct = <T>(values: readonly T[]): number => new Set(values).size;

function kindRow(
  kind: HallucinationKind,
  findings: readonly PageFinding[],
  total: number,
): KindRow {
  const byTool = new Map<string, KindTool>();
  for (const finding of findings) {
    const key = `${finding.requestedToolId ?? ""}>${finding.toolId}`;
    const seen = byTool.get(key) ?? {
      toolId: finding.toolId,
      requestedToolId: finding.requestedToolId,
      occurrences: 0,
      worked: 0,
    };
    byTool.set(key, {
      ...seen,
      occurrences: seen.occurrences + 1,
      worked: seen.worked + (finding.worked ? 1 : 0),
    });
  }
  const tools = [...byTool.values()].sort(
    (a, b) =>
      b.occurrences - a.occurrences ||
      a.toolId.localeCompare(b.toolId) ||
      (a.requestedToolId ?? "").localeCompare(b.requestedToolId ?? ""),
  );
  const newest = [...findings].sort(
    (a, b) => b.occurredAt.getTime() - a.occurredAt.getTime() || a.id.localeCompare(b.id),
  );
  return {
    kind,
    group: GROUP_OF[kind],
    occurrences: findings.length,
    share: share(findings.length, total),
    turns: distinct(findings.map((finding) => finding.turnId)),
    sessions: distinct(findings.map((finding) => finding.sessionId)),
    calls: findings.reduce((sum, finding) => sum + finding.repeats, 0),
    lastSeen: latest(findings)!.toISOString(),
    tools: tools.slice(0, KIND_TOOLS),
    moreTools: Math.max(0, tools.length - KIND_TOOLS),
    examples: newest.slice(0, KIND_EXAMPLES).map((finding) => ({
      turnId: finding.turnId,
      eventId: finding.eventId,
      occurredAt: finding.occurredAt.toISOString(),
    })),
  };
}

/** Coverage when none was read: everything (every group and kind checked). */
const EVERYTHING: PageCoverage = {
  requestedToolIds: true,
  errorText: true,
  replies: true,
  modelReads: true,
  toolContent: true,
};

export function buildHallucinationsPage(
  input: HallucinationsPageInput,
  query: HallucinationsQuery,
): HallucinationsPageModel {
  // A kind a later version writes and this page does not know is left out rather than failing the page.
  const findings = input.findings.filter((finding) => kindOf(finding.kind) !== null);
  const total = findings.length;
  const groups = HALLUCINATION_GROUPS.map((group): GroupRow => {
    const inGroup = findings.filter((finding) => GROUP_OF[kindOf(finding.kind)!] === group);
    const kinds = HALLUCINATION_KINDS.filter((kind) => GROUP_OF[kind] === group)
      .map((kind) => ({ kind, of: inGroup.filter((finding) => finding.kind === kind) }))
      .filter((entry) => entry.of.length > 0)
      .map((entry) => kindRow(entry.kind, entry.of, total))
      .sort((a, b) => b.occurrences - a.occurrences || a.kind.localeCompare(b.kind));
    return {
      group,
      occurrences: inGroup.length,
      share: share(inGroup.length, total),
      turns: distinct(inGroup.map((finding) => finding.turnId)),
      sessions: distinct(inGroup.map((finding) => finding.sessionId)),
      lastSeen: latest(inGroup)?.toISOString() ?? null,
      kinds,
      // A group with findings was checked, whatever the coverage reads.
      unchecked:
        inGroup.length > 0 || (group === "tool" && (input.toolNames?.callsOnWorking ?? 0) > 0)
          ? null
          : uncheckedReason(group, input.coverage ?? EVERYTHING),
    };
  });
  const turnsAffected = distinct(findings.map((finding) => finding.turnId));
  return {
    projectId: input.projectId,
    windowDays: input.windowDays,
    state:
      input.lastReadAt === null && total === 0
        ? "not_read"
        : input.turns === 0 && total === 0
          ? "empty"
          : "ready",
    query,
    totals: {
      turns: input.turns,
      turnsAffected,
      rate: input.turns === 0 ? null : Math.min(1, turnsAffected / input.turns),
      occurrences: total,
    },
    groups,
    ...(input.evidence
      ? buildFixes(
          findings.filter((finding) => input.evidence?.has(finding.id)),
          input.evidence,
          input.tools,
        )
      : { fixes: [], open: [] }),
    fixesRead: input.evidence != null,
    fixesOf: input.evidence && input.evidence.size < total ? input.evidence.size : null,
    uncheckedKinds: uncheckedKinds(input.coverage ?? EVERYTHING, findings),
    lastReadAt: input.lastReadAt?.toISOString() ?? null,
    partialAt: input.partialAt?.toISOString() ?? null,
    capped: input.capped,
    aliases: [...(input.aliases ?? [])],
    toolNames: (input.toolNames?.callsOnWorking ?? 0) > 0 ? (input.toolNames ?? null) : null,
    replyShare: input.replyShare ?? null,
  };
}

/** The page when its rows could not be read. */
export function unavailableHallucinationsPage(
  projectId: string,
  windowDays: WindowDays,
  query: HallucinationsQuery,
): HallucinationsPageModel {
  return {
    projectId,
    windowDays,
    state: "unavailable",
    query,
    totals: { turns: 0, turnsAffected: 0, rate: null, occurrences: 0 },
    groups: HALLUCINATION_GROUPS.map((group) => ({
      group,
      occurrences: 0,
      share: 0,
      turns: 0,
      sessions: 0,
      lastSeen: null,
      kinds: [],
      unchecked: null,
    })),
    fixes: [],
    open: [],
    fixesRead: false,
    fixesOf: null,
    uncheckedKinds: [],
    lastReadAt: null,
    partialAt: null,
    capped: false,
    aliases: [],
    toolNames: null,
    replyShare: null,
  };
}
