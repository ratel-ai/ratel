# `lib/readings/trace-signals` (L4)

The Agent health reading: what a project's closed turns say about its agent. A **signal run**
walks the ledger's closed turns through the detectors, builds claims and persists them as
`trace_signals` (open, resolved, acknowledged) with the finished `trace_signal_runs` row;
**workflows** are the recurring tool sequences mined from those turns, named by a model when a
key is set and placed by the judge; **self-corrections** are the moments the agent backtracked
inside a turn, stored per turn and read as issues by the run; **outcomes** are what each turn,
session and task came to, read behind the `sentimentAnalysis` switch; **hallucinations** are what
the agent made up, read by rules behind the `hallucinationDetection` switch. Everything here is derived data:
the next run rewrites it, and nothing stores query text, error text or an end-user id.

| Folder | Holds | Writes |
|---|---|---|
| `signals/` | the detectors (`detect-*`), accumulators, pairs, prerequisites, journey and flow models, the OpenTelemetry facts, the compute pass (`compute.ts`, `compute-job.ts`), the run and signal queries, the analysis context a run reads besides turns | `trace_signal_runs`, `trace_signals`, `trace_turns.workflow_id` |
| `workflows/` | mining (`itemsets`, `mine`, `assign`, `order`, `health`, `detect`), placement (`place`), model names (`label*`), judge decisions (`decide*`) | `trace_workflow_labels`, `trace_workflow_verdicts`, `trace_workflow_insights` |
| `self-corrections/` | the one definition of a retry, switch, give-up, repeated search or repeated ask (`detect`), reply phrases, the per-run reading (`run`, `run-job`, `run-queries`) | `trace_self_corrections` |
| `outcomes/` | Sentiment analysis's reading, run with each signal run when `sentimentAnalysis` is on for the project's organization: the rule layer reads the trace (`read`, `followed`, `search-runs`, `error-cause`, `tasks`, `rows`, `run`, `run-job`, `run-queries`, `summary`); the model layer puts closed questions about the person's words to an edition's question engine (`questions`, `task-question`, `question-content`, `ask`, `ask-queries`, `model-read`, `reply-reading`, `text-queries`), capped per run and cached by content in `trace_workflow_verdicts`; `fusion` sets the result. `gate.ts` and `questions-gate.ts` are the switch (the page's and the job's). The questions go to an edition's own engine (`composition.closedQuestions`) while it is configured and the organization's decision vendor is the engine's, else to that decision vendor (`decisions/closed-questions.ts`); with neither, nothing is asked and the rows are the rules' and the sentiment lexicon's | `trace_turn_outcomes`, `trace_session_outcomes`, `trace_task_outcomes` |
| `hallucinations/` | Hallucination detection's reading, run with each signal run when `hallucinationDetection` is on for the project's organization. Rules, no model call and no settings (rule version 5, [ADR 0035](../../../../../docs/adr/0035-hallucination-grounding-rules.md); a new version makes the next reading rewrite its window and drop older rows elsewhere, as the outcome reading does), except `done_but_person_says_not`, which stands on the outcome reading's model answer and is shown as not checked where no model read the window (`views/health/hallucinations/page-model.ts`, `uncheckedKinds`): `detect` reads a turn's steps with their error text (`error-shapes`), the tool each call asked for and the reply (`claims`, `action-class`) into ten kinds in four groups (`kinds`): `unknown_tool`, `tool_rerouted`, `tool_action_changed`; `unknown_reference`, `value_not_allowed`, `wrong_reference`; `reply_contradicts_result`, `corrected_by_person`; `claimed_done_after_failure`, `done_but_person_says_not` (a reply that claims completion on a turn the outcome reading stored as `false_success`: a model read the reply as saying done over a failed trace). A runtime's wrapper around a tool's error ("Error executing tool X: …") is read past, an error sent as a code (`result:http_404:project_not_found`) is read as its words, and a claim is read only from statements, not questions, conditions or instructions. Error words come from `payload.error_text` (the span's status or exception message, kept by OTLP ingest) before the error type. Where the project sends content, `content-queries` loads the model calls of each turn's trace (the last one has the person's messages, each call's arguments and result, and the reply; `trace-content` adds what a helper agent's tools returned) and `content-rules` reads it in memory: a call on a near miss of the record the person asked for, or on another record than the one a result gave for the name they used (`wrong_reference`); a reply whose day or place no source gives where a tool returned another about the same thing (`reply_contradicts_result`; text the agent sent in a call is not a result). An `unknown_reference` stays only where the trace shows the agent made the id up (`invented-reference`): it is in no message, no earlier result and not in the setup, or, with no content, the agent looked it up right after and the same call then worked. `corrected_by_person` stands on the outcome reading's `reply_reaction = 'corrects'` and fires only on an answer (the last call worked, the reply admits nothing) where the next turn changes a fact (`corrections`). `benchmark.test.ts` runs the Site Copilot seed's plan through the reading and holds its recall on the planted hallucinations (at least 45 of 56) and its findings on clean turns (at most 4). `run` pages the window, learns aliases (a requested name that ran as one tool in 3 sessions and 5 calls and worked 90% of the time is a name, not a hallucination; kept in the run summary, `summary.hallucinations.aliases`) and replaces the window's rows (what each group could check is the page's read, `views/health/hallucinations/page-queries.ts`) (`run-queries`, `run-job`). A reading that runs out of the run's time writes nothing and marks the run summary `hallucinations: { partial: true }`; the pages then read the last full check and say a newer one was cut short. `gate.ts` is the switch (the page's, the rail's and the job's) | `trace_hallucinations` |
| root | the view-model vocabulary the signals are stored in (`view.ts`), a turn's calls as the readings walk them (`step-calls.ts`), claims and their templates (with the shared figures, `figures.ts`), the Health score and its pillar math (`health-score.ts`, `health-outcomes.ts`, `health-pillars.ts`), setup facts, the sweep policy and service, how much of its window a reading covers (`coverage.ts`), `schema.ts`, `register.ts` | — |

**How a run happens.** `compute_trace_signals` is enqueued three ways: the daily sweep
(`trace_signal_sweep`, an after-step of the drain, least-recently-run first; it follows a first
or thin reading up after 35 minutes, and reads again after 4 hours when the window holds at least
twice the turns the last reading held, so at most six times in 24 hours; `sweep.ts`), the first reading
once a project has `FIRST_READING_FLOOR` closed turns (the ledger's `onBacklogDrained` seam; and
a first look once before it, at `LOW_CONFIDENCE_FLOOR` closed turns,
`signals/first-look.ts`, which also gives a project's first completed reading its
`first_reading` and `project_age_s` on `trace_signal_run_completed`),
and a reading request carried by a turn build (the `enqueueReading` seam; the health page's
"read now" when it lands). A run reads one window (the organization's limit, up to 90 days,
halved after a time-budget overrun and grown back), claims the project's single live run, and
persists signals and the run in one transaction. After it, the run queues `label_workflows`
when it found workflows and a model key is set, and the readings that follow through
`computeSeams`.

**One source.** A project can hold several agents and MCP servers (ADR-0028). Runs and signals stay
per project. Health and Tasks for one source (`agentKey` or `mcpServer`, FCI-83) are read at
request time: `computeSignals` takes a `source`, and the closed-turn reader keeps only the turns
whose `trace_turns.agent_key` / `mcp_server` match. Health then shows the stored issues that the
source's own turns raise, with the source's figures (`views/health/signals/fixed-window.ts`), and
Tasks reads the latest reading's window again (`views/tasks/page-model.ts`). Without a source,
nothing changes.

**Model use.** Workflow names need a text model from the model kit (`readings/models`,
ADR-0018): Claude with `ANTHROPIC_API_KEY` (`TRACE_WORKFLOW_LABEL_MODEL`, default
`readings/model-defaults.ts`), or the provider `MODEL_PROVIDER` names (its model for the feature); the placement of recent asks in workflows and the "does any tool
do this" check need `OPENAI_API_KEY` through `readings/decisions` (OpenAI is the one judge
engine in this edition; `TRACE_WORKFLOW_MAX_JEV_TOKENS` caps a job's spend,
and `TRACE_WORKFLOW_MAX_JUDGE_TOKENS` is read as an alias). With no key the
run completes, workflows keep their tool-order names, and the label job reports `no_model` and
`no_judge`; nothing leaves the process (`readings/no-outbound-without-key.test.ts`). Each workflow the
decision model chooses between leads with its model-written name (`decide.ts`,
`decisionOptions`), so an ask in the user's own words ("close out release 4.2") meets it; without
the name, decision vendors other than OpenAI answered "none" for most asks. Changing that text
bumps `FRAMING_VERSION`, so cached verdicts are asked again once.

**Evidence guards.** Every detector stays on for every project and checks its own evidence
before it shows a problem: an `asked_again` ask needs a user message to
open its trace and at least `traceSignals.askedAgainMinWords` content words; repeats count
rounds, so calls of one tool within `traceSignals.fanOutGapMs` of each other are a fan-out;
`latency_outlier` compares a tool with its own typical call and skips tools built to wait;
`sequence_chain` needs the pair in `alwaysShare` of one tool's turns; `workflow_slow` stays quiet
when timed tools explain under 20% of a run and no model calls are linked; `Bash:<cmd>` is on
the menu when `Bash` is; `fragmented_intents` is measured, never shown.

Round two (`GUARDS_VERSION` 2): `unknown_tool` counts a menu miss only for a call that failed,
had an unknown outcome or said the tool does not exist, and not after a loader call
(`isLoaderTool`); framework bookkeeping tools (`isFrameworkTool`, `signals/turn-facts.ts`) never
open `repeat_invoke` or `sequence_chain` and are no wasted repeats; MCP `mcp__<server>__`
names, Codex's `update_plan` and wait tools (`repeatsByDesign`, `signals/tool-names.ts`)
repeat by design too, a turn a shadow experiment searched for through `experiment_*` events
(`signals/experiment-search.ts`) is not Blind, and the padding card states the floors it fired on; `latency_outlier` also skips
waits for a person in any language, approval tools, sub-agent calls and a wait's shape;
`sequence_chain` states its stronger side (`metrics.strongSide`); turns from a history import
(`SignalTurn.imported`) open no failure card; the Completed tile reads the run's own outcome
and prefers the customer's (`ratel.run.outcome`, `agent.turn.outcome`); and a tool's
self-corrections that only repeat its `error_loop` fold into it (`self-corrections/fold.ts`);
a task's `self_correcting` fix names only one of the tools the task lists
(`metrics.fixTool`, `self-corrections/issues.ts`), never a tool outside them; and a turn's input
tokens are its model calls' `gen_ai.usage.input_tokens` (cache reads already in them), so a
turn with one call above `MAX_CALL_INPUT_TOKENS` (a run's usage summed on one span, as Beluga
3.3–3.6 sent) has no input tokens and is left out of `token_heavy` (`signals/otel-facts.ts`).

Stored signals carry
`metrics.guardsVersion` (`GUARDS_VERSION`, `signals/queries.ts`), and one stored by an older
release resolves at its first miss instead of its second.

**Run steps (ADR-0020).** One model of steps for every project, with no project
kind. `run-steps/query.ts` reads a window's spans from ClickHouse (the newest 50,000 at most:
a light query finds where they start, the full read begins there, both with a memory limit), and
`run-steps/fold.ts` folds them: a run is one turn (one trace's spans), its conversation counted per flow
but not the unit; a step is
any span, named as the Traces view names it (`ingest/otlp/step-kind.ts`); a span inside a model,
tool or search call is part of that step. It keeps per step calls, failures, retries (the same
step right after it failed), the median time and own time (less the steps inside it), per hop the runs that moved from one step to the
next, and the commonest shapes with runs, finish rate and run time. The compute job stores it as
`summary.runSteps` (`run-steps/types.ts`), best-effort: a failed read stores none.
Nothing is expected that the spans do not show, so nothing reads as missing: `run-steps/content.ts`
reads what content the traces hold from the stored setup facts (model calls with or without their
words, or none), and `profile-store.ts` hands the pages only that, with no kind (`watch` null,
`ReadProfile`). No project kind is read or stored: ADR-0017's kind detection, picker and MCP tools are gone (the
`project_profile_overrides` table stays until a later migration drops it); with nothing read yet
every page reads as before #571.

**Runs with no tool call.** An agent or a workflow of model calls and plain
steps has no tool call to send; its run span makes the turn. Each signal
run counts those turns apart (`DayBucket.toolless`, `isToollessRun`), by the rule of the runs with
tools (`completedOf`). Every reader takes its days through `dailyFor` (`toolless-run-health.ts`):
Completed and the score's "runs end well" count both kinds of run (a project that also sends SDK events keeps the SDK figures: the same run can be a turn in
each lane), and a stored score says so (`ScoreBasis`), so the page compares it only with scores that counted
the same runs. A reading with no tool call at all (`callsNoTool`) has its failed and slow steps
(`run-steps/highlights.ts`, picked from the stored run steps) in place of the tool figures.

**Run-level issues (RTL-410, ADR-0020).** `signals/detect-host.ts` raises the run-level issues a tool
provider has without any content: failures by release, one caller misusing a tool, a tool
failing on many calls, people giving up after a failed run, stalled calls against the tool's
own median (long-polls left out), and `gen_ai.agent.name` / `ratel.run.*` coverage gaps. They
read the root spans from ClickHouse (`otel-facts-query.ts`): a run fails when its last call
failed, its root errored or its `ratel.run.outcome` says so, which the Completed tile counts too.

**Seams.** `register.ts` fills the ledger's `ledgerSeams` (`enqueueReading`,
`onBacklogDrained`) when the registry loads. `signals/compute-job.ts` exports `computeSeams`:
`enqueueTopics` (the topics registration fills it), `enqueueExplore` (the tool-explorer
reading), `enqueueFixDrafts` (fix drafts, `views/fix-drafts`) and `enqueueTaskScores` (live task
scores, `views/task-scorers`); unset, a run queues nothing
after itself, and a failed enqueue never fails the run. `storeSessionIssues`
(`views/health/session-issues`) is a step and not a queue: after the run is persisted it writes
the run's window as session issues, behind `sessionIssues`; unset or
off nothing is read or written, a failure is logged and the run stands, and a run over its time
budget skips it.

**Where things live.** `signals/compute-job.ts` has no flag gate: the follow-on enqueues are
seams, and the outcome reading runs only with `sentimentAnalysis` on (`outcomesEnabled`).
`signals/analysis-context.ts` is the L4 half of the signals ledger; the closed-turn readers are
`lib/ledger/closed-turns.ts`. `sweep-service.ts` has no gate and reads no organization.
`workflows/decide-job.ts` uses OpenAI only, with the corpus from the runtime catalog. The page read models (`page-model*`, `page-state*`, `tiles`, `flow-*`, `issue-examples`,
`ledger-facts*`, `signals/claims-*`, `signals/story`, the self-corrections page files) are
`lib/views/health`; `turn-detail*`, `turn-linked` and `linked-copy.test` (the turn page of
Traces) are `lib/views/traces`.

In `outcomes/`: the switch (`gate.ts`, `questions-gate.ts`) is the core's `sentimentAnalysis`,
read through `featureEnabled`; `run-job.ts` takes the engine from `composition.closedQuestions`
while it is configured and serves the organization's decision vendor, else that vendor through
`decisions/closed-questions.ts`; the
limits of `ask.ts`, `question-content.ts` and `search-runs.ts` are `traceOutcomes.*` in
`web/src/config.ts`; `switch.integration.test.ts` runs the job with the switch off and on. The
page files (`page-*`, `overview`, `example`, `completion-card`) are `lib/views/traces/sentiment`
and `lib/views/health/root-causes`.

**Silent causes (since outcome rule version 4 and task rule version 5, [ADR 0036](../../../../../docs/adr/0036-silent-causes-share-the-issue-rules.md)).**
A run can fail silently: its spans end OK, but the person got no whole answer, or the work did
not happen. With `sessionIssues` on (`endingsSwitch`, `outcomes/questions-gate.ts`), each reader
in `outcomes/endings/` reads the window's turns after the walk. When two readers find a cause in
one turn, the first in `ENDING_READERS` wins. A turn with a cause fails with that cause, and its
task is `not_completed` with the cause as its `reason`. A reader that cannot tell gives a doubt
(`TurnDoubt`) in place of a cause. The turn keeps it (`trace_turn_outcomes.doubt`), so a later
reading of the session still knows it, and a task that ends on one is `unknown` with the doubt as its
`cause`. A reader reads only what the window
holds. When the window lacks what a reader reads, the reader is not run, and the run summary
lists its cause in `fusion.endingsUnread`, so a zero is never read as "none". Each cause uses
the same rule as the Agent health issue or hallucination kind it matches, so both name the same
runs. `trace-problems/bench/completion-agreement.test.ts` checks this on the bench, and
`completion-measure.test.ts` checks that no clean control fails.

| Cause | The run… | Rule | Shared with | The project must send |
|---|---|---|---|---|
| `time_limit_cut` | stopped at the same length as many other runs, far over the usual run, while still working | `timeLimitCuts` (`trace-problems/detect-run.ts`) | issue `time_limit_cut` | run spans with their start and duration, and enough runs in the window for a baseline |
| `looped_out` | ended inside a repeated call or a circle of calls, with no answer at the close of the run. Where the run closed on a tool of the loop that does more than look things up (the agent may speak through it), the task is `unknown` | `endedInLoop` (`signals/loops.ts`), `answeredAtEnd` (`signals/cut-off.ts`) | issues `repeated_call`, `call_circle` | tool calls, and model calls with the same trace id that show no answer came: without them the loop is an issue only |
| `tool_pending` | ended after its last model call asked for a tool that never started, and that tool runs elsewhere in the window. Where the tool is not known or never seen running (the app may run it outside the trace), or the session's next run starts within 30 seconds or a later run of the session runs the tool (it may have waited for approval), the task is `unknown` | `runEndedOnPendingTool` (`signals/cut-off.ts`), `continuedRuns` (`signals/continued.ts`) | issue `tool_pending` | model calls with a finish reason, and tool calls (some run in the window must have one) |
| `hidden_error` | ended on a tool call that reported OK, but its result opens with an error, and the agent did not call again. It fails no task: where a call that changes something, or the run's last call, holds the error, the task is `unknown` | `runEndsOnHiddenError` (`signals/hidden-error.ts`) | issue `hidden_error` | tool calls with their result captured, and their trace ids |
| `no_answer` | ended without an answer: its last model call was cut off; where that call sent no output count and no finish reason, the task is `unknown` | `runEndedWithoutAnswer`, `endingUnreported` (`signals/cut-off.ts`) | issue `run_no_answer` | model calls with a finish reason, or with output tokens on most runs (`endingsReadOf`) |
| `answer_cut` | ended with its last model call stopped at the output limit. A helper call beside the answer is not read; where a whole answer came earlier, the task is `unknown` | `stoppedAtLimit`, `answeredAtEnd`, `answeredBeforeLimit` (`signals/cut-off.ts`) | issue `answer_truncated` | model calls with a finish reason |
| `empty_answer` | ended its turn with no visible text: 0 output tokens, or all of them reasoning. Where the reply was captured, or every call of the run says 0, the task is `unknown` | `runEndedEmpty` (`signals/cut-off.ts`) | issue `empty_answer` | model calls with output token usage, and reasoning tokens where the model uses them |
| `claimed_without_action` | replied that an action was done ("Archived the project") when no call of that kind worked. It fails no task: the task is `unknown` | `claimWithoutCall` (`outcomes/endings/claimed-without-action.ts`) | none | the agent's replies (content capture) |
| `could_not_do` | replied only that the agent cannot do it, after lookups alone (English). It fails no task: "I can't" is right where no tool does it, so the task is `unknown`. So is one that ends on a rule, a condition or a missing detail (`limited`), or on something not found (`no_data`) | `readRefusal` (`outcomes/refusal-reading.ts`) | the refusal wording of `self-corrections/phrases.ts` | the agent's replies and the person's messages (content capture) |
| `abandoned` | ended on a question to the person, who sent nothing after it in a session that went quiet; where a call had worked, the reply said more than its question, or the question only offers a next step, the task is `unknown` | `open-question.ts` (`outcomes/endings/`) | none | the agent's replies, sessions that are one person's, and the model layer for questions the rules leave open |

`CAUSE_ISSUES` (`views/health/task-issues/cause-issues.ts`) holds the issue of each cause in code: a
task that ended on a cause links to it. `could_not_do`, `claimed_without_action`
and `abandoned` have none. The requests in `could_not_do` are listed as missing abilities
(`views/health/missing-abilities/`), apart from the failed tasks.

The rules already read a run that failed (an error span), and most readers skip it.
`time_limit_cut` names such a run too, but its result does not change. To add a cause, add its reader file in `outcomes/endings/`, put it in
`ENDING_READERS`, add the value to `FUSION_CAUSES`, raise both rule versions, and use the
issue's rule, never a copy of it.

**A rule may fail a task only when it is right 19 times in 20.** Failing a good task is worse
than missing a bad one. `outcomes/bench/` holds the labelled cases: the Site Copilot generator's
truth, hand-written replies and pairs of messages, and blind batches by writers who had not seen
the rules (a batch is blind for its first run only). `scoreRule` counts what a rule caught and the good tasks it wrongly failed, and
`mayFail` holds the bar. A rule under the bar may give `unknown`, never `not_completed`. Add cases
before you write or change a rule, and read each set's score apart: the generator has few reply
templates, so a full score there says little.

**What belongs to one task (task rule version 7).** Where no model read the person's message, rules
do (`outcomes/follow-ups.ts`). An objection ("that's not right") and a pause with no message stay in
the task before them. A retry ("try again?") and a repeat of the same words within 30 minutes stay
in it only when the turn before did not succeed. A different id or number is a new task. A session
that ends on 3 searches or more (`searchRunMinSearches`) with no call after them is one `unknown`
task. It is outside the success rate.

**A "not found" for a known record.** When an earlier call of the session gave the agent the record
that the next call does not find, the cause is `tool_fault`, not `wrong_reference`
(`outcomes/given-reference.ts`).

**What a task cost (task rule version 6).** Each task row stores `cost_usd`, `tokens` (input
and output) and `priced`, so pages sum stored rows in SQL. `outcomes/turn-cost.ts` reads each
turn from one source, so no call counts twice. An SDK run that links OpenTelemetry model calls
(`signals/linked-runs.ts`) takes those calls, priced with the project's price book: the cost its
Traces page shows. Every other turn takes the Postgres `events` rows of its traces, with the cost
they were stored with. A trace an SDK run linked is not read again, and a trace two turns share
is split evenly between them. `outcomes/task-cost.ts` sums a task's turns. `priced` is true only
when a call was found and every call had a price. A call with no price (an unknown model, no
usage) or a linked-call read cut at `traceSignals.maxLinkRows` makes it false, and `cost_usd` is
then the sum of the priced calls, or null. The costs are read within what is left of the run's
time budget. A read that fails or runs out of time stores the tasks with all three null, and the
reading still finishes. A stored cost uses the prices of the day the task was read: after a
price change, it changes only when the task is read again.

In `hallucinations/`: the switch (`gate.ts`) is the core's `hallucinationDetection`, read
through `featureEnabled`; `switch.integration.test.ts` runs the job behind the real gate with
`FF_HALLUCINATION_DETECTION` unset, `0` and `1`. The reading needs no core gate of its own:
`run.ts` asks its `enabled` dep first and returns null, so with the switch off nothing is loaded
or written.
The page files (`page-*`, `paths`, `fixes` with the causes and the traces they rest on (`fix-causes`, `fix-evidence`), read by `fix-load` for Need you, `rate-card`, `turn-markers`) are `lib/views/health/hallucinations`.

**Where the trace data comes from.** The events (`trace_events`), spans and trace summaries are
read from ClickHouse (ADR-0025). A join with the turn ledger or a reading's table, which stay in
Postgres, is two steps: the ids from Postgres, then the events by id from ClickHouse
(`../trace-event-reads.ts`). The model calls' messages (`events`) stay in Postgres. The tests
seed ClickHouse: `signals/integration-support.ts` writes the fixtures' events there
(`seedLedger`, `seedFixtureEvents`) and clears the project's rows on each `setupDb`.
