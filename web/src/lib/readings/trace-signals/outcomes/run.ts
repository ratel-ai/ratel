import type { ClosedTurnPage, listClosedTurnsPage } from "@/lib/ledger/closed-turns";
import { TURN_IDLE_CLOSE_MS } from "@/lib/ledger/constants";
import { walkClosedTurnPages } from "@/lib/ledger/turn-pages";
import type { StepDraft } from "@/lib/ledger/types";
import { getLogger } from "@/lib/platform/logger";
import { reportServerException } from "@/lib/platform/telemetry";
import { nodeIdOf } from "@/lib/readings/tool-explorer/units";
import type { TurnContent } from "@/lib/readings/trace-signals/hallucinations/content-rules";
import { callOfStep } from "@/lib/readings/trace-signals/hallucinations/run";
import type { OutcomeAsk, OutcomeVerdict } from "@/lib/readings/trace-signals/outcomes/ask";
import {
  type EndingContext,
  type EndingReader,
  type EndingTurn,
  type EndingWords,
  readEndings,
} from "@/lib/readings/trace-signals/outcomes/endings";
import { loopOfSteps } from "@/lib/readings/trace-signals/outcomes/endings/looped-out";
import { createCauseTally, readError } from "@/lib/readings/trace-signals/outcomes/error-cause";
import {
  type FollowUp,
  type FollowUpTurn,
  followUps,
} from "@/lib/readings/trace-signals/outcomes/follow-ups";
import {
  failureInDoubt,
  sessionOutcome,
  turnResult,
} from "@/lib/readings/trace-signals/outcomes/fusion";
import { referenceWasGiven } from "@/lib/readings/trace-signals/outcomes/given-reference";
import {
  FAILURE_FOLLOWED,
  type FailureFollowed,
  type FusionCause,
  OUTCOME_RULE_VERSION,
  type OutcomeCause,
  SESSION_OUTCOMES,
  type SessionOutcome,
  TASK_RESULTS,
  type TaskResult,
  TURN_RESULTS,
  type TurnDoubt,
  type TurnResult,
} from "@/lib/readings/trace-signals/outcomes/kinds";
import type {
  ModelReadContext,
  ModelReadResult,
  ModelTurn,
  StoredQuestions,
} from "@/lib/readings/trace-signals/outcomes/model-read";
import { NO_ANSWERS, type TurnAnswerRow } from "@/lib/readings/trace-signals/outcomes/questions";
import {
  inOrder,
  readSession,
  readTurnOutcome,
  type SessionTurn,
} from "@/lib/readings/trace-signals/outcomes/read";
import {
  type ReplyReaction,
  replyReactionByRule,
} from "@/lib/readings/trace-signals/outcomes/reply-reading";
import {
  type SessionOutcomeRowDraft,
  type TurnOutcomeRowDraft,
  turnOutcomeRow,
} from "@/lib/readings/trace-signals/outcomes/rows";
import type {
  ReplyReactionRow,
  RunEndings,
  TaskOutcomeRowDraft,
  TurnResultRow,
} from "@/lib/readings/trace-signals/outcomes/run-queries";
import {
  NO_SEARCH_CONTEXT,
  type SearchContext,
  unmetSearches,
} from "@/lib/readings/trace-signals/outcomes/search-fit";
import { searchRuns } from "@/lib/readings/trace-signals/outcomes/search-runs";
import { taskCostOf } from "@/lib/readings/trace-signals/outcomes/task-cost";
import {
  segmentTasks,
  type TaskVerdict,
  taskOutcome,
} from "@/lib/readings/trace-signals/outcomes/tasks";
import type { TurnCost } from "@/lib/readings/trace-signals/outcomes/turn-cost";
import {
  readsTurn,
  type SelfCorrectionTrust,
  trustOf,
} from "@/lib/readings/trace-signals/self-corrections/detect";
import { endingsReadOf } from "@/lib/readings/trace-signals/signals/cut-off";
import type { RunToolCall } from "@/lib/readings/trace-signals/signals/hidden-error";
import type { SignalTurn } from "@/lib/readings/trace-signals/signals/types";
import { stepCalls } from "@/lib/readings/trace-signals/step-calls";
import type { RunBasis } from "@/lib/readings/trace-signals/workflows/run-basis";

/**
 * The outcome reading inside a signal run (`compute_trace_signals`): every
 * closed turn ending in the run's window, read under the run-boundary rules
 * the self-corrections use (`trustOf`), gives its failure streaks with what
 * followed each (`followed.ts`), the cause of each failed call from its error
 * message (`error-cause.ts`) and its search runs (`search-runs.ts`). The
 * window's `trace_turn_outcomes` rows are replaced with what was read, then
 * every session those turns belong to is folded again from all of its turn
 * rows (`readSession`), so a session that started before the window keeps its
 * first turn.
 *
 * Turns are walked a page at a time under the signal run's wall-clock budget
 * (a `TimeBudgetError` propagates). Nothing is written until the walk is
 * done, so a reading that runs out of time leaves the window's earlier rows
 * as they were.
 *
 * Then the fusion (`fusion.ts`), in code: every turn read gets its result
 * from its rule facts and its answers, and every session folded gets its
 * outcome from its turn rows. Every session folded is also cut into tasks
 * (`tasks.ts`), each with its result: the task question's answer where the
 * model layer gave one in this run, else the one stored with the task.
 *
 * The rule layer asks no model. When a Sage key is configured AND the
 * project's organization has Sentiment analysis on (`questions-gate.ts`), the
 * model layer (`model-read.ts`) then asks its closed questions about the same
 * turns, capped and cached, and its answers go on the rows the rules just
 * wrote. Without either, no error text is kept past its page, no call is made
 * and the rows are rule-only (the agent's replies and the person's messages
 * are still read by rules, REPLIES and FOLLOW-UPS below); the summary says which was missing
 * (`questionsOff`). The model
 * layer is best-effort: when it fails, the rule rows and the summary stand.
 *
 * REPLIES. Where the project captures the agent's replies, each turn's
 * reply is loaded after the walk and read for how the person took the turn
 * before it (`reply-reading.ts`): by rules always, and by the reply question
 * when the model layer is on, for turns whose person's message was not sent.
 * The answer goes on the turn's row as `reply_reaction`, and the session and
 * task folds read it where the person's own reaction is missing.
 *
 * FOLLOW-UPS. Where no model read what a message is, rules do
 * (`follow-ups.ts`): a retry, a repeat, an objection or a pause goes on with
 * the task before it. The messages of the sessions being cut are read some
 * sessions at a time, in memory, and only how each turn follows is kept, for
 * the cut alone; it is not stored.
 *
 * A RECORD A TOOL GAVE. A call that did not find a record it was given by an
 * earlier call of the session is the tools' fault, not a wrong reference
 * (`given-reference.ts`): read after the walk, for those calls alone, where
 * the project sends arguments and results. It changes a cause, never a result.
 *
 * SILENT FAILURES. With `sessionIssues` on (`endingsSwitch`), the window's
 * turns are read for a silent failure after the walk, in one pass: the
 * OpenTelemetry runs' model calls are loaded once, so the window decides once
 * how its runs are read (`endingsReadOf`), then every reader in `endings/`
 * reads the turns and the first cause per turn wins (`ENDING_READERS`). A
 * turn with a cause failed, with that cause, whatever its calls did: without
 * it the rules call such a turn completed when one of its calls worked (a run
 * that ended without an answer, `no_answer`, or on one cut at the output
 * limit, `answer_cut`: the spans end OK). Off, or when the runs cannot be
 * read, turns are read by their calls alone; a reader that fails is left out
 * and the others stand.
 *
 * PRIVACY: error messages are read a page at a time and sorted into a cause
 * in memory. With the model layer on, a clipped copy stays in memory until
 * the questions are built, then is dropped. Rows and the summary hold closed
 * values, counts, ids and times.
 */

const logger = getLogger("trace-signals/outcomes");

/** What a run stores in `trace_signal_runs.summary.outcomes`. Counts only. */
export interface StoredOutcomes {
  version: 1;
  ruleVersion: number;
  /** Which runs and sessions the reading trusted. */
  trust: SelfCorrectionTrust;
  /** Turn rows written: the turns read in the window. */
  turns: number;
  /** Session rows written: the sessions those turns belong to. Zero when sessions are not trusted. */
  sessions: number;
  failedCalls: number;
  /** Failed calls whose error message was gone or never sent: they have no cause. */
  errorsUnread: number;
  /** Failed calls by cause, every read one counted once. */
  causes: Record<OutcomeCause, number>;
  /** Distinct normalized messages no pattern knew. */
  otherShapes: number;
  streaks: number;
  /** Failure streaks by what followed them. */
  followed: Record<FailureFollowed, number>;
  unmetSearches: number;
  catalogListings: number;
  /** Sessions whose last turn asked for something and got no successful call. */
  openRequests: number;
  /** The fusion's counts for this run (`fusion.ts`). */
  fusion: StoredFusion;
  /** Tasks folded, by result (`tasks.ts`); absent when tasks are not stored. */
  tasks?: Record<TaskResult, number>;
  /** The model layer's questions in this run; absent when they did not run and the rows are rule-only. */
  questions?: StoredQuestions;
  /** Why the questions did not run; absent when they did. */
  questionsOff?: QuestionsOff;
}

/**
 * Why a reading asked no question: no configured Sage key (`no_key`), a cap
 * of zero (`cap_zero`), the organization's Sentiment analysis flag off
 * (`switch_off`), or the model layer failing before it answered (`failed`).
 */
export type QuestionsOff = "no_key" | "cap_zero" | "switch_off" | "failed";

/** What the fusion decided in a run. Counts only. */
export interface StoredFusion {
  /** Turns read, by result; a turn nothing is known about is in none. */
  results: Record<TurnResult, number>;
  /** Turns whose reply said done while the trace ended in an error. */
  falseCompletions: number;
  /** Sessions folded, by outcome. */
  sessions: Record<SessionOutcome, number>;
  /** Turns that failed silently, by their cause (`endings/`), a reader that failed left out; absent when that reading is off. */
  endingTurns?: Partial<Record<FusionCause, number>>;
  /** The silent causes not read because the window lacks what they read (no captured replies for `claimed_without_action`). */
  endingsUnread?: FusionCause[];
  /** Of those, the sessions decided from the trace alone: no answer about the person's text was part of it. */
  ruleOnlySessions: number;
}

export interface OutcomeRunDeps {
  listPage: typeof listClosedTurnsPage;
  /** The window's run basis (`run-basis.ts`), as the signal run decides it. */
  loadBasis: (projectId: string, window: { start: Date; end: Date }) => Promise<RunBasis>;
  /** The error messages of these `trace_events` ids, by id; an id is absent when its event is pruned or sent no message. */
  loadErrors: (
    projectId: string,
    eventIds: readonly string[],
  ) => Promise<ReadonlyMap<string, string>>;
  /** The calls of these turns with their arguments and results, by turn id, where content is captured. Absent: a cause is read from the error message alone. */
  loadTurnContents?: (
    projectId: string,
    turns: ReadonlyArray<readonly [turnId: string, eventIds: readonly string[]]>,
  ) => Promise<ReadonlyMap<string, TurnContent>>;
  /** The words of these searches, by event id; absent where they were not sent. Absent: none are read. */
  loadSearchQueries?: (
    projectId: string,
    eventIds: readonly string[],
  ) => Promise<ReadonlyMap<string, string>>;
  /** When each tool was last called in each of these sessions. Absent: what a search listed is never compared with what it asked. */
  loadLastCalls?: (
    projectId: string,
    sessionIds: readonly string[],
  ) => Promise<ReadonlyMap<string, ReadonlyMap<string, Date>>>;
  /** Replaces the rule layer's columns for the turns ending in `range`; returns the sessions whose turn rows changed. */
  replaceTurnRows: (
    projectId: string,
    range: { from: Date; to: Date },
    rows: readonly TurnOutcomeRowDraft[],
    at: Date,
  ) => Promise<{ written: number; sessions: string[] }>;
  /** Every stored turn row of these sessions, as the fold reads them, by session id. */
  loadSessionTurns: (
    projectId: string,
    sessionIds: readonly string[],
  ) => Promise<ReadonlyMap<string, readonly SessionTurn[]>>;
  /** Replaces the rule layer's columns for these sessions: a session with no row in `rows` loses its row. */
  replaceSessionRows: (
    projectId: string,
    sessionIds: readonly string[],
    rows: readonly SessionOutcomeRowDraft[],
    at: Date,
  ) => Promise<number>;
  /**
   * The model layer (`model-read.ts`): the window's turns in, their answers
   * out; null when the questions are off. Absent: the reading is rule-only.
   */
  readModel?: (
    projectId: string,
    turns: readonly ModelTurn[],
    context: ModelReadContext,
  ) => Promise<ModelReadResult | null>;
  /** Why `readModel` is absent, when it is; `no_key` when not said. */
  questionsOff?: Extract<QuestionsOff, "no_key" | "cap_zero">;
  /**
   * The switch of the questions: the Sentiment analysis flag of the project's
   * organization (`questions-gate.ts`). Asked once per reading, before the
   * walk, and only when `readModel` is there; off, or failing, means no text
   * is kept or loaded and no call is made. Absent: on.
   */
  questionsSwitch?: (projectId: string) => Promise<boolean>;
  /** The model calls of these runs, by OTel trace id (`loadRunEndings`). Absent: no turn is read for a silent failure. */
  loadRunEndings?: (
    projectId: string,
    traceIds: readonly string[],
  ) => Promise<ReadonlyMap<string, RunEndings>>;
  /**
   * The tool calls of these runs, by OTel trace id (`loadRunToolCalls`), loaded
   * at most once per reading and only when a reader asks. Absent: the readers
   * that read tool calls read nothing.
   */
  loadRunToolCalls?: (
    projectId: string,
    traceIds: readonly string[],
  ) => Promise<ReadonlyMap<string, readonly RunToolCall[]>>;
  /**
   * The switch of the silent-failure reading: `sessionIssues` for the
   * project's organization, asked once per reading. A switch that cannot be
   * read is off. Absent: on.
   */
  endingsSwitch?: (projectId: string) => Promise<boolean>;
  /** The silent-cause readers to run, in order. Absent: all of them (`ENDING_READERS`). A measurement runs a subset to compare. */
  endingReaders?: readonly EndingReader[];
  /**
   * Of these turns, the ones that are their session's last, in a session with
   * no event since `quietBefore` (`loadQuietLastTurns`). With `loadRunReplies`,
   * what the `abandoned` reader needs; absent, it reads nothing.
   */
  loadQuietLastTurns?: (
    projectId: string,
    turnIds: readonly string[],
    quietBefore: Date,
  ) => Promise<ReadonlySet<string>>;
  /** The agent's final reply of each of these runs (trace ids), where content is captured. */
  loadRunReplies?: (
    projectId: string,
    traceIds: readonly string[],
  ) => Promise<ReadonlyMap<string, string>>;
  /** The model's answers to these asks, by ask key: the model layer's own asking. Absent with it. */
  askQuestions?: (
    projectId: string,
    asks: readonly OutcomeAsk[],
  ) => Promise<ReadonlyMap<string, OutcomeVerdict>>;
  /** Writes the fused result on the turns' rows. Absent: results are counted, not stored. */
  writeTurnResults?: (projectId: string, rows: readonly TurnResultRow[]) => Promise<void>;
  /** Writes the model layer's answers on the turns' rows. */
  writeTurnAnswers?: (projectId: string, rows: readonly TurnAnswerRow[]) => Promise<void>;
  /** The task question's stored answers of these sessions' tasks. Absent: none are reused. */
  loadTaskVerdicts?: (
    projectId: string,
    sessionIds: readonly string[],
  ) => Promise<ReadonlyMap<string, TaskVerdict>>;
  /** The agent's reply in each of these turns (turn id and its first steps' event ids), where content is captured. Absent: replies are not read. */
  loadReplyTexts?: (
    projectId: string,
    turns: ReadonlyArray<readonly [string, readonly string[]]>,
  ) => Promise<ReadonlyMap<string, string>>;
  /**
   * The reply in the turn scope after each of these turns (turn id, session id, first steps' event ids), where the
   * SDK reports scopes: a scope with no call still has the reply after the turn before it. A scoped turn with nothing
   * to read maps to "". Absent: only built turns are paired.
   */
  loadNextScopeReplies?: (
    projectId: string,
    turns: ReadonlyArray<readonly [string, string, readonly string[]]>,
  ) => Promise<ReadonlyMap<string, string>>;
  /** Writes each turn's reaction inferred from the next reply, or null. */
  writeReplyReactions?: (projectId: string, rows: readonly ReplyReactionRow[]) => Promise<void>;
  /**
   * What each of these turns' model calls cost (`turn-cost.ts`), by turn id. Read within what is
   * left of the time budget; failing or out of time, the tasks are stored unpriced. Absent: unpriced.
   */
  loadTurnCosts?: (
    projectId: string,
    turnIds: readonly string[],
  ) => Promise<ReadonlyMap<string, TurnCost>>;
  /** The turns of these sessions with the message that started each (`loadFollowUpTurns`), for the follow-up rules. Absent: no turn is joined by rule. */
  loadFollowUpTurns?: (
    projectId: string,
    sessionIds: readonly string[],
  ) => Promise<readonly FollowUpTurn[]>;
  /** Replaces these sessions' task rows. Absent: tasks are not stored. */
  replaceTaskRows?: (
    projectId: string,
    sessionIds: readonly string[],
    rows: readonly TaskOutcomeRowDraft[],
    at: Date,
  ) => Promise<number>;
  now: () => Date;
  timeBudgetMs: number;
  /** Epoch ms the budget counts from: the job's start, so this shares the run's budget. */
  startedAt: number;
  pageSize: number;
}

export interface OutcomeRunInput {
  window: { start: Date; end: Date };
}

export interface OutcomeRunResult {
  stored: StoredOutcomes;
}

const failedCalls = (steps: readonly StepDraft[]): StepDraft[] =>
  steps.filter((step) => nodeIdOf(step) !== null && step.outcome === "error");

/** The event that carries a failed call's error: its end, or the call itself when it is one event. */
const errorEventOf = (step: StepDraft): string => step.endTraceEventId ?? step.traceEventId;

/** One turn as the model layer reads it: its calls with their outcome, and the searches no listed tool fits. */
function modelTurn(
  turn: SignalTurn,
  row: TurnOutcomeRowDraft,
  messages: ReadonlyMap<string, string>,
  context: SearchContext,
): ModelTurn {
  const calls = turn.steps.flatMap((step) => {
    const tool = nodeIdOf(step);
    return tool === null
      ? []
      : [
          {
            tool,
            outcome: step.outcome ?? ("unknown" as const),
            error: step.outcome === "error" ? (messages.get(errorEventOf(step)) ?? null) : null,
          },
        ];
  });
  return {
    turnId: turn.id,
    sessionId: turn.sessionId,
    startedAt: row.startedAt,
    searchEvents: turn.steps
      .filter((step) => step.kind === "search")
      .map((step) => step.traceEventId),
    turnKey: turn.turnKey ?? null,
    calls,
    unmetSearchEvents: unmetSearches(turn.steps, context).at(-1)?.eventIds ?? [],
    rule: { failedCalls: row.failedCalls, unmetSearches: row.unmetSearches, cause: row.cause },
  };
}

/** Run one outcome reading for the window. Throws `TimeBudgetError` on overrun, before anything is written. */
export async function recordOutcomes(
  projectId: string,
  input: OutcomeRunInput,
  deps: OutcomeRunDeps,
): Promise<OutcomeRunResult> {
  const range = { from: input.window.start, to: input.window.end };
  const trust = trustOf(await deps.loadBasis(projectId, input.window));
  const rows: TurnOutcomeRowDraft[] = [];
  const tally = createCauseTally();
  // A key and the switch, both: decided before the walk, so a reading that will ask nothing keeps no text.
  let questionsOff: QuestionsOff | null = !deps.readModel
    ? (deps.questionsOff ?? "no_key")
    : (await switchedOn(projectId, deps))
      ? null
      : "switch_off";
  const readModel = questionsOff === null ? deps.readModel : undefined;
  // Kept only when the model layer will run: a rule-only reading holds no text past its page.
  const modelTurns: ModelTurn[] = [];
  // Each turn's first steps, to find its trace and the reply in it. Ids only.
  const stepEvents = new Map<string, string[]>();
  // Each turn with its OpenTelemetry run (`otlp:<trace id>`), for the silent-failure readers. Ids only.
  const endingTurns: EndingTurn[] = [];
  // The turns with a call that did not find a record: whose fault it was is read after the walk.
  const notFound: NotFoundTurn[] = [];

  const readPage = async (turns: readonly SignalTurn[]) => {
    const events = turns.flatMap((turn) => failedCalls(turn.steps).map(errorEventOf));
    const messages =
      events.length > 0 ? await deps.loadErrors(projectId, events) : new Map<string, string>();
    const searched = await searchContexts(projectId, turns, trust.sessions, deps);
    for (const turn of turns) {
      const context = searched.get(turn.id) ?? NO_SEARCH_CONTEXT;
      const causeAt = new Map<number, OutcomeCause>();
      for (const step of failedCalls(turn.steps)) {
        const reading = readError(messages.get(errorEventOf(step)));
        if (!reading) continue;
        tally.add(reading);
        causeAt.set(step.ordinal, reading.cause);
      }
      const outcome = readTurnOutcome(turn.steps, context);
      const row = turnOutcomeRow(turn, outcome, causeAt);
      rows.push(row);
      if (deps.loadTurnContents && [...causeAt.values()].includes("wrong_reference"))
        notFound.push({ turn, causeAt, row, reread: () => turnOutcomeRow(turn, outcome, causeAt) });
      endingTurns.push({
        turnId: turn.id,
        sessionId: turn.sessionId,
        runId: turn.turnKey?.startsWith(OTLP_TURN_PREFIX)
          ? turn.turnKey.slice(OTLP_TURN_PREFIX.length)
          : null,
        loop: loopOfSteps(turn.steps),
        okTools: stepCalls(turn.steps).flatMap(({ step, node }) =>
          step.outcome === "ok" ? [node] : [],
        ),
      });
      if (deps.loadReplyTexts || deps.loadTurnContents)
        stepEvents.set(
          turn.id,
          turn.steps.slice(0, 3).map((step) => step.traceEventId),
        );
      if (readModel) modelTurns.push(modelTurn(turn, row, messages, context));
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

  for (const { row, reread, given } of await givenReferences(
    projectId,
    notFound,
    trust.sessions ? rows : [],
    stepEvents,
    deps,
  )) {
    tally.move("wrong_reference", "tool_fault", given);
    Object.assign(row, reread());
  }

  const at = deps.now();
  const replaced = await deps.replaceTurnRows(projectId, range, rows, at);
  // Each turn's own reply, where replies are captured and sessions are one person's: read in memory, never kept.
  // Null when they could not be read.
  const ownReplies = trust.sessions ? await turnReplies(projectId, stepEvents, deps) : undefined;
  // The reply in the turn after each turn, in session order, on the same terms.
  // Null when they could not be read: the reactions read before stay.
  const readReplies = trust.sessions
    ? await nextReplyByTurn(projectId, rows, stepEvents, ownReplies ?? null, deps)
    : new Map<string, string>();
  const nextReplies = readReplies ?? new Map<string, string>();
  const asked = await modelLayer(
    projectId,
    modelTurns,
    { range, sessions: trust.sessions, nextReplies },
    { readModel, writeTurnAnswers: deps.writeTurnAnswers },
  );
  const model = asked.model;
  if (asked.failed) questionsOff = "failed";
  // The word readers ask "did the person answer?": only where a session's turns are one person's, in order.
  const words = trust.sessions ? endingWords(projectId, deps, readModel !== undefined) : undefined;
  // Replies that hold no text say nothing a claim could be read from: the claim reader is then unread.
  const endings = await turnEndings(
    projectId,
    endingTurns,
    ownReplies && ownReplies.size > 0 ? ownReplies : undefined,
    deps,
    words,
    deps.loadTurnContents ? contentLoaders(projectId, stepEvents, deps) : undefined,
  );
  // The fusion, turn by turn: the rule facts just read and the answers, where there are any.
  const facts = rows.map((row) => ({
    ...row,
    ending: endings?.byTurn.get(row.turnId),
    replied: (ownReplies?.get(row.turnId) ?? "").trim() !== "",
  }));
  const fused = facts.map((turn) => ({
    turnId: turn.turnId,
    ...turnResult(turn, model?.answers.get(turn.turnId) ?? NO_ANSWERS),
  }));
  // The turns that may have failed or may have answered rightly: a task that ends on one is `unknown`.
  const doubts = new Map<string, TurnDoubt>([
    ...facts
      .filter(failureInDoubt)
      .map((turn): [string, TurnDoubt] => [turn.turnId, "failed_call"]),
    ...(endings?.doubts ?? []),
  ]);
  if (fused.length > 0)
    await deps.writeTurnResults?.(
      projectId,
      fused.map(({ turnId, result, source, cause }) => ({
        turnId,
        result,
        source,
        cause,
        doubt: doubts.get(turnId) ?? null,
      })),
    );
  // How the person took each turn, from the next reply: the model's answer, else the rules'.
  if (deps.writeReplyReactions && deps.loadReplyTexts && readReplies) {
    const following = nextTurns(rows);
    const inferred = rows.map((row): ReplyReactionRow => {
      const byModel = model?.replyReactions.get(row.turnId) ?? null;
      const reply = nextReplies.get(row.turnId);
      const next = following.get(row.turnId);
      // The reply may be of a scope with no call, which is no turn: only the next turn's own reply is about its calls.
      const failedCall =
        next !== undefined && next.failedCalls > 0 && ownReplies?.get(next.turnId) === reply;
      const byRule: ReplyReaction | null = byModel
        ? null
        : replyReactionByRule(reply, { failedCall });
      return {
        turnId: row.turnId,
        reaction: byModel ?? byRule,
        source: byModel ? "model" : byRule ? "rule" : null,
      };
    });
    await deps.writeReplyReactions(projectId, inferred);
  }
  // Sessions are folded only where a session's turns are one user's, in order.
  const turnsBySession =
    trust.sessions && replaced.sessions.length > 0
      ? await deps.loadSessionTurns(projectId, replaced.sessions)
      : new Map<string, readonly SessionTurn[]>();
  const sessionRows = [...turnsBySession].flatMap(
    ([sessionId, turns]): SessionOutcomeRowDraft[] => {
      const reading = readSession(turns);
      // The session's outcome, from every turn row it has: the ones just written and the older ones.
      // Where the person's own reaction is missing, what the next reply shows stands in for it; read by rules
      // alone, the outcome stays the rules' own.
      const fused = sessionOutcome(
        inOrder(turns).map((turn) => ({
          ...turn,
          reaction: turn.reaction ?? turn.replyReaction ?? null,
        })),
      );
      const answered = turns.some(
        (turn) =>
          turn.resultSource === "model" ||
          (turn.satisfaction ?? null) !== null ||
          (turn.reaction ?? null) !== null ||
          turn.replyReactionSource === "model",
      );
      const outcome = fused && !answered ? { ...fused, source: "rule" as const } : fused;
      return reading
        ? [
            {
              sessionId,
              ...reading,
              outcome: outcome?.outcome ?? null,
              outcomeSource: outcome?.source ?? null,
            },
          ]
        : [];
    },
  );
  const sessions = await deps.replaceSessionRows(projectId, replaced.sessions, sessionRows, at);

  // Tasks: every session folded, cut again from all of its turn rows. A session that lost its row
  // above (its turns are gone, or sessions are no longer trusted) loses its tasks with it.
  let taskCounts: Record<TaskResult, number> | undefined;
  if (deps.replaceTaskRows && replaced.sessions.length > 0) {
    const stored =
      (turnsBySession.size > 0
        ? await deps.loadTaskVerdicts?.(projectId, [...turnsBySession.keys()])
        : undefined) ?? new Map<string, TaskVerdict>();
    const costs = await turnCosts(
      projectId,
      [...turnsBySession.values()].flatMap((turns) => turns.map((turn) => turn.turnId)),
      deps,
    );
    const follow = await turnFollowUps(projectId, turnsBySession, deps);
    const taskRows = [...turnsBySession].flatMap(([sessionId, turns]) =>
      segmentTasks(
        turns.map((turn) => ({
          ...turn,
          followUp: follow.get(turn.turnId) ?? null,
          // A turn older than the window keeps the doubt it was read with.
          doubt: doubts.get(turn.turnId) ?? turn.doubt ?? null,
        })),
      ).map((task): TaskOutcomeRowDraft => {
        // The model was asked about the task as it cut it, before a rule joined more turns to it.
        const verdict = task.joinedByRule
          ? null
          : (model?.tasks.get(task.taskId) ?? stored.get(task.taskId) ?? null);
        const outcome = taskOutcome(task, task.turns, verdict);
        return {
          taskId: task.taskId,
          sessionId,
          turnIds: task.turnIds,
          startedAt: task.startedAt,
          endedAt: task.endedAt,
          goalSource: task.goalSource,
          tier: outcome.tier,
          result: outcome.result,
          reason: outcome.reason,
          cause: outcome.cause,
          checked: outcome.checked,
          resultSource: outcome.source,
          answer: verdict && verdict.answer !== "unknown" ? verdict.answer : null,
          answerProbability: verdict?.probability ?? null,
          ...taskCostOf(task.turnIds, costs),
        };
      }),
    );
    await deps.replaceTaskRows(projectId, replaced.sessions, taskRows, at);
    if (turnsBySession.size > 0) {
      const counts = Object.fromEntries(TASK_RESULTS.map((result) => [result, 0])) as Record<
        TaskResult,
        number
      >;
      for (const row of taskRows) counts[row.result as TaskResult] += 1;
      taskCounts = counts;
    }
  }

  const causes = tally.finish();
  const failed = rows.reduce((total, row) => total + row.failedCalls, 0);
  const followed = Object.fromEntries(FAILURE_FOLLOWED.map((kind) => [kind, 0])) as Record<
    FailureFollowed,
    number
  >;
  for (const row of rows) for (const streak of row.failures) followed[streak.followed] += 1;
  const results = Object.fromEntries(TURN_RESULTS.map((result) => [result, 0])) as Record<
    TurnResult,
    number
  >;
  for (const turn of fused) if (turn.result) results[turn.result] += 1;
  const outcomes = Object.fromEntries(SESSION_OUTCOMES.map((outcome) => [outcome, 0])) as Record<
    SessionOutcome,
    number
  >;
  for (const row of sessionRows) if (row.outcome) outcomes[row.outcome] += 1;
  return {
    stored: {
      version: 1,
      ruleVersion: OUTCOME_RULE_VERSION,
      trust,
      turns: replaced.written,
      sessions,
      failedCalls: failed,
      errorsUnread: rows.reduce((total, row) => total + row.errorsUnread, 0),
      causes: causes.byCause,
      otherShapes: causes.otherShapes,
      streaks: rows.reduce((total, row) => total + row.failures.length, 0),
      followed,
      unmetSearches: rows.reduce((total, row) => total + row.unmetSearches, 0),
      catalogListings: rows.reduce((total, row) => total + row.catalogListings, 0),
      openRequests: sessionRows.filter((row) => row.openRequest).length,
      fusion: {
        results,
        falseCompletions: fused.filter((turn) => turn.falseCompletion).length,
        sessions: outcomes,
        ruleOnlySessions: sessionRows.filter((row) => row.outcomeSource === "rule").length,
        ...(endings ? { endingTurns: endings.turns } : {}),
        ...(endings && endings.unread.length > 0 ? { endingsUnread: endings.unread } : {}),
      },
      ...(taskCounts ? { tasks: taskCounts } : {}),
      ...(model ? { questions: model.stored } : {}),
      ...(questionsOff ? { questionsOff } : {}),
    },
  };
}

/** A turn with a call that did not find a record, and its row built again from its causes. */
interface NotFoundTurn {
  turn: SignalTurn;
  causeAt: Map<number, OutcomeCause>;
  row: TurnOutcomeRowDraft;
  reread: () => TurnOutcomeRowDraft;
}

/**
 * The turns whose missing record an earlier call of the session had given the
 * agent (`given-reference.ts`), with how many such calls each has; their
 * `causeAt` says `tool_fault` for them. The session's earlier turns come from
 * `rows` (empty where a session is not one person's: then only the turn's own
 * calls count). Empty when content is not captured or could not be read: the
 * causes then stay the message's own. Never throws. PRIVACY: arguments and
 * results are read in memory and dropped.
 */
async function givenReferences(
  projectId: string,
  notFound: readonly NotFoundTurn[],
  rows: readonly TurnOutcomeRowDraft[],
  stepEvents: ReadonlyMap<string, readonly string[]>,
  deps: Pick<OutcomeRunDeps, "loadTurnContents">,
): Promise<Array<NotFoundTurn & { given: number }>> {
  if (!deps.loadTurnContents || notFound.length === 0) return [];
  const sessions = new Set(notFound.map(({ turn }) => turn.sessionId));
  const before = rows
    .filter((row) => sessions.has(row.sessionId))
    .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime());
  const ids = new Set([...before, ...notFound.map(({ row }) => row)].map((row) => row.turnId));
  let contents: ReadonlyMap<string, TurnContent>;
  try {
    contents = await deps.loadTurnContents(
      projectId,
      [...ids].map((id) => [id, stepEvents.get(id) ?? []] as const),
    );
  } catch (err) {
    logger.error({ err, project_id: projectId }, "outcome call contents failed");
    reportServerException(err, `project:${projectId}`, { operation: "trace_outcomes_contents" });
    return [];
  }
  return notFound.flatMap((one) => {
    const { turn, causeAt } = one;
    const content = contents.get(turn.id);
    if (!content) return [];
    const earlier = before
      .filter((row) => row.sessionId === turn.sessionId && row.startedAt < turn.startedAt)
      .flatMap((row) => contents.get(row.turnId)?.calls ?? []);
    let given = 0;
    for (const [ordinal, cause] of causeAt) {
      const index = cause === "wrong_reference" ? callOfStep(turn.steps, content, ordinal) : null;
      if (index === null) continue;
      if (!referenceWasGiven(content.calls[index]!, [...earlier, ...content.calls.slice(0, index)]))
        continue;
      causeAt.set(ordinal, "tool_fault");
      given += 1;
    }
    return given > 0 ? [{ ...one, given }] : [];
  });
}

/**
 * What a page's turns need to tell a search no tool fits (`search-fit.ts`):
 * the words of the runs nothing was run for, and, where sessions are one
 * person's, what their sessions called. Nothing is loaded for the other turns.
 */
async function searchContexts(
  projectId: string,
  turns: readonly SignalTurn[],
  sessions: boolean,
  deps: Pick<OutcomeRunDeps, "loadSearchQueries" | "loadLastCalls">,
): Promise<Map<string, SearchContext>> {
  const open = turns.filter((turn) => searchRuns(turn.steps).some((run) => run.kind === "not_run"));
  if (open.length === 0) return new Map();
  const [queries, calls] = await Promise.all([
    deps.loadSearchQueries?.(
      projectId,
      open.flatMap((turn) =>
        turn.steps.flatMap((step) => (step.kind === "search" ? [step.traceEventId] : [])),
      ),
    ),
    sessions
      ? deps.loadLastCalls?.(projectId, [...new Set(open.map((turn) => turn.sessionId))])
      : undefined,
  ]);
  return new Map(
    open.map((turn) => [
      turn.id,
      {
        queries: queries ?? NO_SEARCH_CONTEXT.queries,
        lastCalls: calls ? (calls.get(turn.sessionId) ?? new Map()) : null,
      },
    ]),
  );
}

/** An OpenTelemetry turn's key: the run is the trace after it. */
const OTLP_TURN_PREFIX = "otlp:";

/**
 * The window's silent failures (`endings/`), read in one pass: the runs' model
 * calls loaded once, then every reader. Null when the reading is off (no
 * loader, the switch off or unreadable), has neither an OpenTelemetry run nor
 * a captured reply to read, or the runs could not be loaded. Never throws:
 * the rule rows stand without it.
 */
async function turnEndings(
  projectId: string,
  turns: readonly EndingTurn[],
  replies: ReadonlyMap<string, string> | undefined,
  deps: Pick<
    OutcomeRunDeps,
    "loadRunEndings" | "loadRunToolCalls" | "endingsSwitch" | "endingReaders"
  >,
  words?: EndingWords,
  contents?: Pick<EndingContext, "asks" | "pendingTools">,
): Promise<Awaited<ReturnType<typeof readEndings>> | null> {
  const runIds = turns.flatMap((turn) => (turn.runId === null ? [] : [turn.runId]));
  // No OpenTelemetry run and no reply in the window: nothing to read, and the switch is not asked.
  if (!deps.loadRunEndings || (runIds.length === 0 && !replies)) return null;
  try {
    if (deps.endingsSwitch && !(await deps.endingsSwitch(projectId))) return null;
    const runs =
      runIds.length > 0
        ? await deps.loadRunEndings(projectId, runIds)
        : new Map<string, RunEndings>();
    const endingsRead = endingsReadOf([...runs.values()].map((run) => run.calls));
    const loadTools = deps.loadRunToolCalls;
    let tools: ReturnType<NonNullable<typeof loadTools>> | undefined;
    const toolCalls =
      loadTools && runIds.length > 0
        ? () => {
            tools ??= loadTools(projectId, runIds);
            return tools;
          }
        : undefined;
    const read = await readEndings(
      turns,
      {
        projectId,
        runs,
        endingsRead,
        ...(toolCalls ? { toolCalls } : {}),
        ...(replies ? { replies } : {}),
        ...(words ? { words } : {}),
        ...contents,
      },
      deps.endingReaders,
    );
    for (const { cause, err } of read.failed) {
      logger.error({ err, project_id: projectId, cause }, "silent-failure reader failed");
      reportServerException(err, `project:${projectId}`, {
        operation: "trace_outcomes_ending_reader",
      });
    }
    return read;
  } catch (err) {
    logger.error({ err, project_id: projectId }, "silent-failure reading failed");
    reportServerException(err, `project:${projectId}`, {
      operation: "trace_outcomes_no_answer",
    });
    return null;
  }
}

/** What a reader reads of these turns' own messages, loaded in memory and dropped: the asks, and the tools left pending. */
function contentLoaders(
  projectId: string,
  stepEvents: ReadonlyMap<string, readonly string[]>,
  deps: Pick<OutcomeRunDeps, "loadTurnContents">,
): Required<Pick<EndingContext, "asks" | "pendingTools">> {
  const load = async <T>(
    turnIds: readonly string[],
    of: (content: TurnContent) => T,
  ): Promise<Map<string, T>> => {
    const contents = await deps.loadTurnContents?.(
      projectId,
      turnIds.map((id) => [id, stepEvents.get(id) ?? []] as const),
    );
    return new Map([...(contents ?? [])].map(([id, content]) => [id, of(content)]));
  };
  return {
    asks: (turnIds) => load(turnIds, (content) => content.ask),
    pendingTools: (turnIds) => load(turnIds, pendingToolsOf),
  };
}

/** The calls the conversation ends on with no result: what the model asked for last. */
function pendingToolsOf({ calls }: Pick<TurnContent, "calls">): string[] {
  const answered = calls.findLastIndex((call) => call.result !== null);
  return calls.slice(answered + 1).map((call) => call.name);
}

/**
 * The word readers' loaders, when the deps have them. A session counts as
 * closed once it has been quiet for longer than the session idle time
 * (`TURN_IDLE_CLOSE_MS`). The model is asked only where the model layer runs.
 */
function endingWords(
  projectId: string,
  deps: Pick<OutcomeRunDeps, "loadQuietLastTurns" | "loadRunReplies" | "askQuestions" | "now">,
  modelOn: boolean,
): EndingWords | undefined {
  const { loadQuietLastTurns, loadRunReplies, askQuestions } = deps;
  if (!loadQuietLastTurns || !loadRunReplies) return undefined;
  const quietBefore = new Date(deps.now().getTime() - TURN_IDLE_CLOSE_MS);
  return {
    quietLastTurns: (turnIds) => loadQuietLastTurns(projectId, turnIds, quietBefore),
    replies: (runIds) => loadRunReplies(projectId, runIds),
    ...(modelOn && askQuestions ? { ask: (asks) => askQuestions(projectId, asks) } : {}),
  };
}

/** The questions' switch, asked once. A switch that cannot be read is off: asking is never the fallback. */
async function switchedOn(
  projectId: string,
  deps: Pick<OutcomeRunDeps, "questionsSwitch">,
): Promise<boolean> {
  if (!deps.questionsSwitch) return true;
  try {
    return await deps.questionsSwitch(projectId);
  } catch (err) {
    logger.error({ err, project_id: projectId }, "outcome questions switch failed");
    reportServerException(err, `project:${projectId}`, {
      operation: "trace_outcomes_questions_switch",
    });
    return false;
  }
}

/**
 * The model layer's answers for the window's turns, written on their rows;
 * no model when the questions are off or there is no turn to ask about, and
 * `failed` when the layer threw. Never throws: the rule rows are already
 * written and stand on their own.
 */
async function modelLayer(
  projectId: string,
  turns: readonly ModelTurn[],
  context: ModelReadContext,
  deps: Pick<OutcomeRunDeps, "readModel" | "writeTurnAnswers">,
): Promise<{ model: ModelReadResult | null; failed: boolean }> {
  if (!deps.readModel || turns.length === 0) return { model: null, failed: false };
  try {
    const model = await deps.readModel(projectId, turns, context);
    if (model && model.rows.length > 0) await deps.writeTurnAnswers?.(projectId, model.rows);
    return { model, failed: false };
  } catch (err) {
    logger.error({ err, project_id: projectId, turns: turns.length }, "outcome model layer failed");
    reportServerException(err, `project:${projectId}`, { operation: "trace_outcomes_model_layer" });
    return { model: null, failed: true };
  }
}

/**
 * The agent's reply in the turn after each turn of the window, by turn id:
 * turns of one session in order, each paired with the reply of the next. A
 * session's last turn has none. Empty when replies are not read or none was
 * captured, null when they could not be read. Never throws: replies are a
 * hint, and the rows stand without them.
 */
async function nextReplyByTurn(
  projectId: string,
  rows: readonly { turnId: string; sessionId: string; startedAt: Date }[],
  stepEvents: ReadonlyMap<string, string[]>,
  /** Each turn's own reply (`turnReplies`); null when they could not be read. */
  own: ReadonlyMap<string, string> | null,
  deps: Pick<OutcomeRunDeps, "loadReplyTexts" | "loadNextScopeReplies">,
): Promise<Map<string, string> | null> {
  const out = new Map<string, string>();
  if (!deps.loadReplyTexts || stepEvents.size === 0) return out;
  if (own === null) return null;
  const replies = new Map<string, string>();
  let byScope: ReadonlyMap<string, string>;
  try {
    const sessionOf = new Map(rows.map((row) => [row.turnId, row.sessionId]));
    // The next scope's reply first: it covers a "thanks" the agent answered with no call.
    byScope = deps.loadNextScopeReplies
      ? await deps.loadNextScopeReplies(
          projectId,
          [...stepEvents].map(
            ([turnId, ids]) => [turnId, sessionOf.get(turnId) ?? "", ids] as const,
          ),
        )
      : new Map<string, string>();
    for (const [turnId, reply] of own) if (!byScope.has(turnId)) replies.set(turnId, reply);
  } catch (err) {
    logger.error({ err, project_id: projectId }, "outcome replies failed");
    reportServerException(err, `project:${projectId}`, { operation: "trace_outcomes_replies" });
    return null;
  }
  // "" marks a turn of a session that reports scopes but has nothing to read: no fallback pairing for it.
  for (const [turnId, reply] of byScope) if (reply) out.set(turnId, reply);
  if (replies.size === 0) return out;
  for (const [turnId, next] of nextTurns(rows)) {
    const reply = out.has(turnId) ? undefined : replies.get(next.turnId);
    if (reply) out.set(turnId, reply);
  }
  return out;
}

/** The turn after each turn of its session, by turn id. A session's last turn has none. */
function nextTurns<Row extends { turnId: string; sessionId: string; startedAt: Date }>(
  rows: readonly Row[],
): Map<string, Row> {
  const bySession = new Map<string, Row[]>();
  for (const row of rows) {
    const turns = bySession.get(row.sessionId);
    if (turns) turns.push(row);
    else bySession.set(row.sessionId, [row]);
  }
  const out = new Map<string, Row>();
  for (const turns of bySession.values()) {
    turns.sort(
      (a, b) => a.startedAt.getTime() - b.startedAt.getTime() || (a.turnId < b.turnId ? -1 : 1),
    );
    for (const [i, next] of turns.slice(1).entries()) out.set(turns[i]!.turnId, next);
  }
  return out;
}

/**
 * The agent's reply in each turn of the window, by turn id (`loadReplyTexts`).
 * Empty when replies are not read, null when they could not be read. Never
 * throws. PRIVACY: the text is handed to the reading and dropped.
 */
async function turnReplies(
  projectId: string,
  stepEvents: ReadonlyMap<string, string[]>,
  deps: Pick<OutcomeRunDeps, "loadReplyTexts">,
): Promise<ReadonlyMap<string, string> | null> {
  if (!deps.loadReplyTexts || stepEvents.size === 0) return new Map();
  try {
    return await deps.loadReplyTexts(projectId, [...stepEvents]);
  } catch (err) {
    logger.error({ err, project_id: projectId }, "outcome replies failed");
    reportServerException(err, `project:${projectId}`, { operation: "trace_outcomes_replies" });
    return null;
  }
}

/** Sessions whose messages are held at once. */
const FOLLOW_UP_SESSIONS = 500;

/**
 * How each turn of these sessions follows the one before it (`follow-ups.ts`),
 * by turn id, for the sessions with more than one turn. Read within what is
 * left of the time budget; what could not be read is absent, and its turns stay
 * tasks of their own. Never throws. PRIVACY: messages are held for one batch of
 * sessions and dropped.
 */
async function turnFollowUps(
  projectId: string,
  turnsBySession: ReadonlyMap<string, readonly SessionTurn[]>,
  deps: Pick<OutcomeRunDeps, "loadFollowUpTurns" | "now" | "startedAt" | "timeBudgetMs">,
): Promise<Map<string, FollowUp>> {
  const out = new Map<string, FollowUp>();
  const { loadFollowUpTurns } = deps;
  if (!loadFollowUpTurns) return out;
  const sessions = [...turnsBySession].flatMap(([id, turns]) => (turns.length > 1 ? [id] : []));
  try {
    for (let i = 0; i < sessions.length; i += FOLLOW_UP_SESSIONS) {
      if (deps.now().getTime() - deps.startedAt >= deps.timeBudgetMs) {
        logger.warn({ project_id: projectId }, "no time left to read follow-ups");
        break;
      }
      const turns = await loadFollowUpTurns(projectId, sessions.slice(i, i + FOLLOW_UP_SESSIONS));
      for (const [turnId, follow] of followUps(turns)) out.set(turnId, follow);
    }
  } catch (err) {
    logger.error({ err, project_id: projectId }, "follow-ups unreadable; turns stay apart");
    reportServerException(err, `project:${projectId}`, { operation: "trace_outcomes_follow_ups" });
  }
  return out;
}

/**
 * The turns' costs, read within what is left of the reading's time budget;
 * null when there is no reader, no time left, or the read fails or runs out of
 * time (logged and reported): the tasks are then stored unpriced, and the
 * reading goes on.
 */
async function turnCosts(
  projectId: string,
  turnIds: readonly string[],
  deps: Pick<OutcomeRunDeps, "loadTurnCosts" | "now" | "startedAt" | "timeBudgetMs">,
): Promise<ReadonlyMap<string, TurnCost> | null> {
  if (!deps.loadTurnCosts || turnIds.length === 0) return null;
  const left = deps.timeBudgetMs - (deps.now().getTime() - deps.startedAt);
  if (left <= 0) {
    logger.warn(
      { project_id: projectId },
      "no time left to read task costs; tasks stored unpriced",
    );
    return null;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      deps.loadTurnCosts(projectId, turnIds),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`task costs not read within ${left} ms`)), left);
      }),
    ]);
  } catch (err) {
    logger.error({ err, project_id: projectId }, "task costs unreadable; tasks stored unpriced");
    reportServerException(err, `project:${projectId}`, { operation: "trace_outcomes_task_cost" });
    return null;
  } finally {
    clearTimeout(timer);
  }
}
