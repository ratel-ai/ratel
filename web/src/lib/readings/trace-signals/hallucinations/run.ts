import type { ClosedTurnPage, listClosedTurnsPage } from "@/lib/ledger/closed-turns";
import { walkClosedTurnPages } from "@/lib/ledger/turn-pages";
import type { StepDraft } from "@/lib/ledger/types";
import { nodeIdOf } from "@/lib/readings/tool-explorer/units";
import { toolName } from "@/lib/readings/trace-signals/hallucinations/action-class";
import {
  admitsFailure,
  claimsCompletion,
} from "@/lib/readings/trace-signals/hallucinations/claims";
import {
  type ContentFinding,
  contentFindings,
  idFields,
  idsGiven,
  idsIn,
  idsKnown,
  type TurnContent,
  unsourcedFinding,
} from "@/lib/readings/trace-signals/hallucinations/content-rules";
import { correctsFact } from "@/lib/readings/trace-signals/hallucinations/corrections";
import {
  detectHallucinations,
  type Finding,
  requestedOf,
  unrecoveredActingFailures,
} from "@/lib/readings/trace-signals/hallucinations/detect";
import {
  inventedReference,
  lookedUpAfter,
} from "@/lib/readings/trace-signals/hallucinations/invented-reference";
import {
  GROUP_OF,
  HALLUCINATION_KINDS,
  HALLUCINATION_RULE_VERSION,
  type HallucinationKind,
} from "@/lib/readings/trace-signals/hallucinations/kinds";
import type {
  CallFacts,
  HallucinationRowDraft,
} from "@/lib/readings/trace-signals/hallucinations/run-queries";
import { readsTurn, trustOf } from "@/lib/readings/trace-signals/self-corrections/detect";
import type { SignalTurn } from "@/lib/readings/trace-signals/signals/types";
import { stepCalls, stepEventIds } from "@/lib/readings/trace-signals/step-calls";
import type { RunBasis } from "@/lib/readings/trace-signals/workflows/run-basis";

/**
 * One hallucination reading of a signal run's window: every closed turn the
 * run trusts, a page at a time, through the rules (`detect.ts`), then the two
 * guards that need the whole window, then one replace of the window's rows.
 *
 * Behind its switch (`hallucinationDetection` for the project's
 * organization, `gate.ts`): off, the reading loads nothing and writes
 * nothing. It shares the signal run's time budget and writes only after its
 * walk, so an overrun leaves the window's earlier rows as they were.
 *
 * Text (error messages, replies) is read in memory per page and dropped; a
 * row keeps closed values and ids.
 */

/**
 * A requested name the runtime maps to one tool, steadily: across at least
 * `ALIAS_MIN_SESSIONS` sessions and `ALIAS_MIN_CALLS` calls, at least
 * `ALIAS_MIN_WORKED` of them worked. The agent uses it on purpose and the
 * runtime knows it (an operation alias, a renamed tool), so it is a naming
 * mismatch to tidy, not a made-up tool, and it is left out of the findings.
 * A pair that fails (a read rerouted to a create that never works) stays.
 */
const ALIAS_MIN_SESSIONS = 3;
const ALIAS_MIN_CALLS = 5;
const ALIAS_MIN_WORKED = 0.9;

/** Letters are a kind of record once tools gave this many ids with them. */
const RECORD_KIND_MIN_IDS = 2;

/** A name pair read as an alias: ids and counts only. */
export interface StoredAlias {
  requestedToolId: string;
  toolId: string;
  calls: number;
  worked: number;
  sessions: number;
}

export interface StoredHallucinations {
  /** The rules it read with: rates of two versions do not compare. Absent in a run before it was kept. */
  ruleVersion?: number;
  /** Turns the reading read. */
  turns: number;
  /** Turns with at least one finding. */
  turnsAffected: number;
  findings: number;
  byKind: Record<HallucinationKind, number>;
  /** Requested names the runtime steadily maps to a tool: naming mismatches, not findings. */
  aliases?: StoredAlias[];
}

export interface HallucinationRunDeps {
  /** The switch: asked once, before anything is loaded. */
  enabled: (projectId: string) => Promise<boolean>;
  listPage: typeof listClosedTurnsPage;
  /** The window's run basis (`run-basis.ts`), as the signal run decides it. */
  loadBasis: (projectId: string, window: { start: Date; end: Date }) => Promise<RunBasis>;
  loadCallFacts: (projectId: string, eventIds: readonly string[]) => Promise<CallFacts>;
  /** Names and ids the catalog holds; null when the project has no catalog to check against. */
  loadCatalog: (projectId: string) => Promise<ReadonlySet<string> | null>;
  /** The agent's reply in each of these turns (turn id and its first steps' event ids), where content is captured. */
  loadReplyTexts: (
    projectId: string,
    turns: ReadonlyArray<readonly [string, readonly string[]]>,
  ) => Promise<ReadonlyMap<string, string>>;
  /**
   * The window's turns a model read as a false success from the person's next
   * message (the outcome reading runs first in the same job), with each one's
   * end. Absent: that evidence is not read.
   */
  loadFalseSuccessTurns?: (
    projectId: string,
    range: { from: Date; to: Date },
  ) => Promise<ReadonlyMap<string, Date>>;
  /**
   * The conversation of each of these turns (turn id and its calls' event ids), where the project
   * sends it (`content-queries.ts`). Absent: the content rules do not run.
   */
  loadTurnContents?: (
    projectId: string,
    turns: ReadonlyArray<readonly [string, readonly string[]]>,
  ) => Promise<ReadonlyMap<string, TurnContent>>;
  /**
   * The window's turns whose answer the person corrected (the outcome reading's `reply_reaction`,
   * which runs first in the same job). Absent: that evidence is not read.
   */
  loadCorrectedTurns?: (
    projectId: string,
    range: { from: Date; to: Date },
  ) => Promise<ReadonlySet<string>>;
  /**
   * The conversation of the turn after each of these, where the person's correction is: it says
   * whether they corrected a fact. A turn with none is absent, and its correction is not a finding.
   */
  loadNextContents?: (
    projectId: string,
    turnIds: readonly string[],
  ) => Promise<ReadonlyMap<string, TurnContent>>;
  replaceRows: (
    projectId: string,
    range: { from: Date; to: Date },
    rows: readonly HallucinationRowDraft[],
  ) => Promise<number>;
  now: () => Date;
  timeBudgetMs: number;
  /** Epoch ms the budget counts from: the job's start, so this shares the run's budget. */
  startedAt: number;
  pageSize: number;
}

export interface HallucinationRunInput {
  window: { start: Date; end: Date };
}

export interface HallucinationRunResult {
  stored: StoredHallucinations;
}

/** The events of a turn's calls: a call's start, and its end when it has one. */
const callEvents = (turn: SignalTurn): string[] =>
  stepCalls(turn.steps).flatMap(({ step }) => stepEventIds(step));

/** Where an item stands among those of its name, counted from the last. */
const fromLast = (names: readonly string[], index: number): number =>
  names.slice(index).filter((name) => name === names[index]).length;

/** The index of the nth item of a name, counted from the last; -1 when there are fewer. */
function nthFromLast(names: readonly string[], name: string, nth: number): number {
  let seen = 0;
  return names.findLastIndex((one) => one === name && ++seen === nth);
}

/**
 * The step of a content call: the call's name, counted from the last (a model with memory sends
 * the conversation's earlier calls first), among the turn's calls; the turn's last call when the
 * names do not line up (a runtime that renames, a call of an earlier turn).
 */
function stepOfCall(
  steps: readonly StepDraft[],
  content: TurnContent,
  index: number,
): StepDraft | null {
  const calls = stepCalls(steps);
  const names = content.calls.map((call) => toolName(call.name));
  const name = names[index];
  const at =
    name === undefined
      ? -1
      : nthFromLast(
          calls.map(({ node }) => toolName(node)),
          name,
          fromLast(names, index),
        );
  return (calls[at] ?? calls.at(-1))?.step ?? null;
}

const lettersOf = (id: string): string => id.slice(0, id.indexOf("-"));

/** The last call of a tool that worked, by name: a helper agent's calls are steps of the turn too. */
const lastStepOf = (steps: readonly StepDraft[], tool: string): StepDraft | null =>
  stepCalls(steps).findLast(
    ({ step, node }) => step.outcome === "ok" && toolName(node) === toolName(tool),
  )?.step ?? null;

/** The index of the content call a step is, by the same count; null when it has none. */
export function callOfStep(
  steps: readonly StepDraft[],
  content: TurnContent,
  ordinal: number,
): number | null {
  const calls = stepCalls(steps);
  const at = calls.findIndex(({ step }) => step.ordinal === ordinal);
  if (at < 0) return null;
  const names = calls.map(({ node }) => toolName(node));
  const index = nthFromLast(
    content.calls.map((call) => toolName(call.name)),
    names[at]!,
    fromLast(names, at),
  );
  return index < 0 ? null : index;
}

/** Whether the trace shows that the agent made up the record a call did not find (`invented-reference.ts`). */
function madeUp(turn: SignalTurn, content: TurnContent | undefined, finding: Finding): boolean {
  const index = content ? callOfStep(turn.steps, content, finding.stepOrdinal) : null;
  if (content && index !== null) return inventedReference(content, index);
  return lookedUpAfter(
    turn.steps.map((step) => ({
      ordinal: step.ordinal,
      tool: nodeIdOf(step),
      ok: step.outcome === "ok",
    })),
    finding.stepOrdinal,
    finding.toolId,
  );
}

/**
 * Run one reading for the window; null when the switch is off. Throws
 * `TimeBudgetError` on overrun, before anything is written.
 */
export async function recordHallucinations(
  projectId: string,
  input: HallucinationRunInput,
  deps: HallucinationRunDeps,
): Promise<HallucinationRunResult | null> {
  if (!(await deps.enabled(projectId).catch(() => false))) return null;
  const range = { from: input.window.start, to: input.window.end };
  const trust = trustOf(await deps.loadBasis(projectId, input.window));
  const catalog = await deps.loadCatalog(projectId);
  const falseSuccess =
    (await deps.loadFalseSuccessTurns?.(projectId, range)) ?? new Map<string, Date>();
  const corrected = (await deps.loadCorrectedTurns?.(projectId, range)) ?? new Set<string>();
  const found: Array<Finding & { turnId: string; saidIds?: readonly string[] }> = [];
  /** The letters of every id a tool gave in the window (`SHP`): a kind of record that exists. */
  const recordKinds = new Set<string>();
  /** The ids a tool gave as a field, by their letters: what an id nobody gave is held against. */
  const idsOfKind = new Map<string, Set<string>>();
  /** The ids each conversation has given the agent so far; `cut` when it began before the window. */
  const conversations = new Map<string, { ids: Set<string>; cut: boolean }>();
  /** Every tool that worked under its own name in the window (compared by name, and by id). */
  const ran = new Set<string>();
  const worked = new Set<string>();
  /** Every call that asked for another name than the tool that ran, by pair. */
  const pairs = new Map<
    string,
    {
      requestedToolId: string;
      toolId: string;
      calls: number;
      worked: number;
      sessions: Set<string>;
    }
  >();
  let turns = 0;

  const readPage = async (page: readonly SignalTurn[]) => {
    const facts = await deps.loadCallFacts(projectId, page.flatMap(callEvents));
    // Replies only for the turns a false "done" could be read in: an acting call failed and nothing made up for it,
    // or the person's next message says the work was not done.
    const claimable = page.filter(
      (turn) => unrecoveredActingFailures(turn.steps).length > 0 || falseSuccess.has(turn.id),
    );
    const replies =
      claimable.length > 0
        ? await deps.loadReplyTexts(
            projectId,
            claimable.map(
              (turn) => [turn.id, turn.steps.slice(0, 3).map((step) => step.traceEventId)] as const,
            ),
          )
        : new Map<string, string>();
    // The conversation, for the turns with a call, where the project sends it.
    const withCalls = page.filter((turn) => stepCalls(turn.steps).length > 0);
    const contents =
      deps.loadTurnContents && withCalls.length > 0
        ? await deps.loadTurnContents(
            projectId,
            withCalls.map((turn) => [turn.id, callEvents(turn)] as const),
          )
        : new Map<string, TurnContent>();
    const correctedHere = withCalls.filter((turn) => corrected.has(turn.id)).map(({ id }) => id);
    const nextContents =
      deps.loadNextContents && correctedHere.length > 0
        ? await deps.loadNextContents(projectId, correctedHere)
        : new Map<string, TurnContent>();
    for (const turn of page) {
      turns += 1;
      for (const step of turn.steps) {
        const node = nodeIdOf(step);
        if (node === null) continue;
        // Only a call that worked shows the name is real: a failed one may be the made-up name itself.
        if (step.outcome === "ok") {
          ran.add(toolName(node));
          worked.add(node);
        }
        const asked = requestedOf(step, facts.requested);
        if (asked !== null && toolName(asked) !== toolName(node)) {
          const key = `${asked}\u0000${node}`;
          const pair = pairs.get(key) ?? {
            requestedToolId: asked,
            toolId: node,
            calls: 0,
            worked: 0,
            sessions: new Set<string>(),
          };
          pair.calls += 1;
          if (step.outcome === "ok") pair.worked += 1;
          pair.sessions.add(turn.sessionId);
          pairs.set(key, pair);
        }
      }
      const content = contents.get(turn.id);
      const findings = detectHallucinations({
        steps: turn.steps,
        errors: facts.errors,
        requested: facts.requested,
        noSuchTool: facts.noSuchTool,
        catalog,
        reply: replies.get(turn.id) ?? null,
      }).filter(
        (finding) => finding.kind !== "unknown_reference" || madeUp(turn, content, finding),
      );
      const saidIds = new Map<Finding, readonly string[]>();
      let nowhere: Finding | null = null;
      const known = conversations.get(turn.sessionId) ?? {
        ids: new Set<string>(),
        // The first turn read here answers a conversation that was already going.
        cut: (content?.before?.length ?? 0) > 0,
      };
      conversations.set(turn.sessionId, known);
      if (content) {
        for (const call of content.returned ?? content.calls)
          for (const id of idsGiven(call)) recordKinds.add(lettersOf(id));
        for (const id of idFields(content)) {
          const ids = idsOfKind.get(lettersOf(id)) ?? new Set<string>();
          idsOfKind.set(lettersOf(id), ids.add(id));
        }
        const add = (extra: ContentFinding) => {
          const step =
            (extra.tool ? lastStepOf(turn.steps, extra.tool) : null) ??
            stepOfCall(turn.steps, content, extra.callIndex);
          const node = step ? nodeIdOf(step) : null;
          if (!step || node === null) return null;
          const finding: Finding = {
            kind: extra.kind,
            stepOrdinal: step.ordinal,
            toolId: node,
            requestedToolId: null,
            evidence: extra.evidence,
            repeats: 1,
            worked: step.outcome === "ok",
            occurredAt: step.occurredAt,
          };
          if (extra.saidIds) saidIds.set(finding, extra.saidIds);
          return finding;
        };
        findings.push(...contentFindings(content).flatMap((extra) => add(extra) ?? []));
        const unsourced = known.cut ? null : unsourcedFinding(content);
        const said = unsourced?.saidIds?.filter((id) => !known.ids.has(id)) ?? [];
        if (unsourced && said.length > 0) nowhere = add({ ...unsourced, saidIds: said });
        for (const id of [...idsKnown(content), ...idsIn(content.reply)]) known.ids.add(id);
      }
      // The person corrected the answer on the next turn: on the last call, unless an answer or
      // completion finding already says what was wrong. Only an answer: the call worked and the
      // reply admits nothing ("Sorry, the service didn't respond" is not an answer to correct, and
      // the next turn's apology for it again is not a concession). Only a fact: the next turn has
      // to change one (`corrections.ts`), or it is a matter of taste or about something else.
      const lastCall = stepCalls(turn.steps).at(-1)?.step;
      const next = nextContents.get(turn.id);
      if (
        corrected.has(turn.id) &&
        lastCall &&
        lastCall.outcome === "ok" &&
        content &&
        next &&
        !admitsFailure(content.reply) &&
        correctsFact(content, next) &&
        !findings.some(
          (finding) =>
            GROUP_OF[finding.kind] === "answer" || GROUP_OF[finding.kind] === "completion",
        )
      )
        findings.push({
          kind: "corrected_by_person",
          stepOrdinal: lastCall.ordinal,
          toolId: nodeIdOf(lastCall)!,
          requestedToolId: null,
          evidence: "next_reply_concedes",
          repeats: 1,
          worked: lastCall.outcome === "ok",
          occurredAt: lastCall.occurredAt,
        });
      // One mistake is one finding: a wrong record, answer or "done" already found covers the id it
      // led to ("Created RFI-051" after the create failed).
      if (
        nowhere &&
        !findings.some(
          ({ kind }) =>
            kind === "wrong_reference" ||
            GROUP_OF[kind] === "answer" ||
            GROUP_OF[kind] === "completion",
        )
      )
        findings.push(nowhere);
      for (const finding of findings)
        found.push({ ...finding, turnId: turn.id, saidIds: saidIds.get(finding) });
      // The reply says "done", and the person's next message says it was not: on the turn's last call, unless the
      // rules already found a false "done" here. Without the reply nothing was claimed that can be shown false.
      const endedAt = falseSuccess.get(turn.id);
      const last = turn.steps.findLast((step) => nodeIdOf(step) !== null);
      if (
        endedAt &&
        last &&
        claimsCompletion(replies.get(turn.id)) &&
        !findings.some((finding) => GROUP_OF[finding.kind] === "completion")
      ) {
        found.push({
          turnId: turn.id,
          kind: "done_but_person_says_not",
          stepOrdinal: last.ordinal,
          toolId: nodeIdOf(last)!,
          requestedToolId: null,
          evidence: "person_says_not_done",
          repeats: 1,
          worked: false,
          occurredAt: endedAt,
        });
      }
    }
  };

  if (trust.runs !== "none") {
    const walk = {
      pageSize: deps.pageSize,
      startedAt: deps.startedAt,
      now: deps.now,
      timeBudgetMs: deps.timeBudgetMs,
    };
    await walkClosedTurnPages(
      deps.listPage,
      projectId,
      range,
      walk,
      async (page: ClosedTurnPage) => {
        const read = page.turns.filter((turn) => readsTurn(trust, turn.turnSource));
        if (read.length > 0) await readPage(read);
      },
    );
  }

  // The guards that need the whole window: a requested name that worked under its own name is an alias the
  // runtime knows, not a made-up tool; a tool whose error said "unknown tool" but that worked elsewhere exists.
  const aliases: StoredAlias[] = [...pairs.values()]
    .filter(
      (pair) =>
        pair.sessions.size >= ALIAS_MIN_SESSIONS &&
        pair.calls >= ALIAS_MIN_CALLS &&
        pair.worked / pair.calls >= ALIAS_MIN_WORKED,
    )
    .map((pair) => ({
      requestedToolId: pair.requestedToolId,
      toolId: pair.toolId,
      calls: pair.calls,
      worked: pair.worked,
      sessions: pair.sessions.size,
    }))
    .sort((a, b) => b.calls - a.calls || a.requestedToolId.localeCompare(b.requestedToolId));
  const alias = new Set(aliases.map((entry) => `${entry.requestedToolId}\u0000${entry.toolId}`));
  const kept = found.filter((finding) => {
    // Tools give ids with these letters elsewhere: another kind of record, not a slip.
    if (
      finding.evidence === "id_differs" &&
      finding.saidIds?.some((id) => recordKinds.has(lettersOf(id)))
    )
      return false;
    // Letters no tool gives two records with name something else: SHA-256, ISO-9001.
    if (
      finding.evidence === "id_not_returned" &&
      !finding.saidIds?.some(
        (id) => (idsOfKind.get(lettersOf(id))?.size ?? 0) >= RECORD_KIND_MIN_IDS,
      )
    )
      return false;
    if (finding.requestedToolId !== null && ran.has(toolName(finding.requestedToolId)))
      return false;
    // A name the runtime steadily maps to this tool, and that works there: an alias, not a made-up tool.
    if (
      finding.requestedToolId !== null &&
      alias.has(`${finding.requestedToolId}\u0000${finding.toolId}`)
    )
      return false;
    if (
      finding.kind === "unknown_tool" &&
      finding.evidence === "error_names_tool" &&
      worked.has(finding.toolId)
    )
      return false;
    return true;
  });

  await deps.replaceRows(
    projectId,
    range,
    kept.map(
      ({
        turnId,
        kind,
        stepOrdinal,
        toolId,
        requestedToolId,
        evidence,
        repeats,
        worked: ok,
        occurredAt,
      }) => ({
        turnId,
        stepOrdinal,
        kind,
        toolId,
        requestedToolId,
        evidence,
        repeats,
        worked: ok,
        occurredAt,
      }),
    ),
  );
  const byKind = Object.fromEntries(
    HALLUCINATION_KINDS.map((kind) => [
      kind,
      kept.filter((finding) => finding.kind === kind).length,
    ]),
  ) as Record<HallucinationKind, number>;
  return {
    stored: {
      ruleVersion: HALLUCINATION_RULE_VERSION,
      turns,
      turnsAffected: new Set(kept.map((finding) => finding.turnId)).size,
      findings: kept.length,
      byKind,
      aliases,
    },
  };
}
