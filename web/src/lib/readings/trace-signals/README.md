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
| `outcomes/` | Sentiment analysis's reading (ratel-cloud #553, RC-357), run with each signal run when `sentimentAnalysis` is on for the project's organization: the rule layer reads the trace (`read`, `followed`, `search-runs`, `error-cause`, `tasks`, `rows`, `run`, `run-job`, `run-queries`, `summary`); the model layer puts closed questions about the person's words to an edition's question engine (`questions`, `task-question`, `question-content`, `ask`, `ask-queries`, `model-read`, `reply-reading`, `text-queries`), capped per run and cached by content in `trace_workflow_verdicts`; `fusion` sets the result. `gate.ts` and `questions-gate.ts` are the switch (the page's and the job's). The questions go to an edition's own engine (`composition.closedQuestions`) while it is configured, else to the decision vendor (`decisions/closed-questions.ts`); with neither, nothing is asked and the rows are the rules' and the sentiment lexicon's | `trace_turn_outcomes`, `trace_session_outcomes`, `trace_task_outcomes` |
| `hallucinations/` | Hallucination detection's reading (ratel-cloud #554), run with each signal run when `hallucinationDetection` is on for the project's organization. Rules, no model call and no settings (rule version 3; a new version makes the next reading rewrite its window and drop older rows elsewhere, as the outcome reading does), except `done_but_person_says_not`, which stands on the outcome reading's model answer and is shown as not checked where no model read the window (`views/health/hallucinations/page-model.ts`, `uncheckedKinds`): `detect` reads a turn's steps with their error text (`error-shapes`), the tool each call asked for and the reply (`claims`, `action-class`) into seven kinds in three groups (`kinds`): `unknown_tool`, `tool_rerouted`, `tool_action_changed`; `unknown_reference`, `value_not_allowed`; `claimed_done_after_failure`, `done_but_person_says_not` (a reply that claims completion on a turn the outcome reading stored as `false_success`: a model read the reply as saying done over a failed trace). A runtime's wrapper around a tool's error ("Error executing tool X: …") is read past, and a claim is read only from statements, not questions, conditions or instructions. `run` pages the window, learns aliases (a requested name that ran as one tool in 3 sessions and 5 calls and worked 90% of the time is a name, not a hallucination; kept in the run summary, `summary.hallucinations.aliases`) and replaces the window's rows (what each group could check is the page's read, `views/health/hallucinations/page-queries.ts`) (`run-queries`, `run-job`). A reading that runs out of the run's time writes nothing and marks the run summary `hallucinations: { partial: true }`; the pages then read the last full check and say a newer one was cut short. `gate.ts` is the switch (the page's, the rail's and the job's) | `trace_hallucinations` |
| root | the view-model vocabulary the signals are stored in (`view.ts`), a turn's calls as the readings walk them (`step-calls.ts`), claims and their templates (with the shared figures, `figures.ts`), the Health score and its pillar math (`health-score.ts`, `health-outcomes.ts`, `health-pillars.ts`), the `healthFixedWindow` switch (`health-fixed-window.ts`: a slow task against the other tasks, calls work as the span tools count failures), setup facts, the sweep policy and service, `schema.ts`, `register.ts` | — |

**How a run happens.** `compute_trace_signals` is enqueued three ways: the daily sweep
(`trace_signal_sweep`, an after-step of the drain, least-recently-run first), the first reading
once a project has `FIRST_READING_FLOOR` closed turns (the ledger's `onBacklogDrained` seam),
and a reading request carried by a turn build (the `enqueueReading` seam; the health page's
"read now" when it lands). A run reads one window (the organization's limit, up to 90 days,
halved after a time-budget overrun and grown back), claims the project's single live run, and
persists signals and the run in one transaction. After it, the run queues `label_workflows`
when it found workflows and a model key is set, and the readings that follow through
`computeSeams`.

**Model use.** Workflow names need a text model from the model kit (`readings/models`,
ADR-0018): Claude with `ANTHROPIC_API_KEY` (`TRACE_WORKFLOW_LABEL_MODEL`, default
`readings/model-defaults.ts`), or the provider `MODEL_PROVIDER` names (its model for the feature); the placement of recent asks in workflows and the "does any tool
do this" check need `OPENAI_API_KEY` through `readings/decisions` (OpenAI is the one judge
engine in this edition; `TRACE_WORKFLOW_MAX_JEV_TOKENS`, upstream's name, caps a job's spend,
and `TRACE_WORKFLOW_MAX_JUDGE_TOKENS` is read as an alias). With no key the
run completes, workflows keep their tool-order names, and the label job reports `no_model` and
`no_judge`; nothing leaves the process (`readings/no-outbound-without-key.test.ts`). Each workflow the
decision model chooses between leads with its model-written name (`decide.ts`,
`decisionOptions`), so an ask in the user's own words ("close out release 4.2") meets it; without
the name, decision vendors other than OpenAI answered "none" for most asks. Changing that text
bumps `FRAMING_VERSION`, so cached verdicts are asked again once.

**Evidence guards.** Every detector stays on for every project and checks its own evidence
before it shows a problem (upstream `ff774dda`): an `asked_again` ask needs a user message to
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
names, Codex's `update_plan` and wait tools (RP-1801, `repeatsByDesign`, `signals/tool-names.ts`)
repeat by design too, a turn a shadow experiment searched for through `experiment_*` events
(`signals/experiment-search.ts`) is not Blind, and the padding card states the floors it fired on; `latency_outlier` also skips
waits for a person in any language, approval tools, sub-agent calls and a wait's shape;
`sequence_chain` states its stronger side (`metrics.strongSide`); turns from a history import
(`SignalTurn.imported`) open no failure card; the Completed tile reads the run's own outcome
and prefers the customer's (`ratel.run.outcome`, `agent.turn.outcome`); and a tool's
self-corrections that only repeat its `error_loop` fold into it (`self-corrections/fold.ts`).

Stored signals carry
`metrics.guardsVersion` (`GUARDS_VERSION`, `signals/queries.ts`), and one stored by an older
release resolves at its first miss instead of its second.

**Flows (RAT-1787), behind `flows`.** One model of steps for every project, with no project
kind. `flows/query.ts` reads a window's `otel_spans` (the newest 50,000 at most), and
`flows/fold.ts` folds them: a run is one turn (one trace's spans), its conversation counted per flow
but not the unit; a step is
any span, named as the Traces view names it (`ingest/otlp/step-kind.ts`); a span inside a model,
tool or search call is part of that step. It keeps per step calls, failures, retries (the same
step right after it failed), the median time and own time (less the steps inside it), per hop the runs that moved from one step to the
next, and the commonest shapes with runs, finish rate and run time. The compute job stores it as
`summary.flows` (`flows/types.ts`) with the flag on, best-effort: a failed read stores none.
Nothing is expected that the spans do not show, so nothing reads as missing: `flows/content.ts`
reads what content the traces hold from the stored setup facts (model calls with or without their
words, or none), and `profile-store.ts` hands the pages only that, with no kind (`watch` null),
when `flows` is on and `projectProfiles` off (`ReadProfile`). `resolvedProfileFor` is the kind, for
Settings and the project-kind MCP tools only.

**Project profiles (RTL-410), behind `projectProfiles`.** Not every project is a chat. `project-profile.ts` reads two
axes from the setup counts every run already takes: who we watch (`conversational`,
`agent_host`, `tool_server`, `search_gateway`, `pipeline`) and what content exists (`text`,
`structure_only`, `none_by_design`, `partial`); the run stores it as `summary.profile`.
`profile-store.ts` resolves it with the project's override (`project_profile_overrides`, set by
an admin through `profile-actions.ts`); with the flag off or unreadable, it is null and every page
reads as a chat. With the flag off the run is the one before #571: no profile is detected or
stored, the root spans (`loadOtelFacts` `runFacts`) and the spans' shape (`loadSetupCounts`
`spanShapes`) are not read, so Completed counts a run by its calls, and the run-level kinds count
as measured with nothing found, so an open one closes. The setup facts follow it (`setupFactsFor`: an agent host is asked
for `gen_ai.agent.name`, `ratel.run.outcome` and argument hashes, never content or tool
definitions). `signals/detect-host.ts` adds the run-level issues a tool
provider has without any content: failures by release, one caller misusing a tool, a tool
failing on many calls, people giving up after a failed run, stalled calls against the tool's
own median (long-polls left out), and `gen_ai.agent.name` / `ratel.run.*` coverage gaps. They
read the root spans of `otel_spans` (`otel-facts-query.ts`): a run fails when its last call
failed, its root errored or its `ratel.run.outcome` says so, which the Completed tile counts too.

**Seams.** `register.ts` fills the ledger's `ledgerSeams` (`enqueueReading`,
`onBacklogDrained`) when the registry loads. `signals/compute-job.ts` exports `computeSeams`:
`enqueueTopics` (the topics registration fills it), `enqueueExplore` (the tool-explorer
reading), `enqueueFixDrafts` (fix drafts, `views/fix-drafts`) and `enqueueTaskScores` (live task
scores, `views/task-scorers`); unset, a run queues nothing
after itself, and a failed enqueue never fails the run.

**Owned files** (they differ from their `ratel-cloud` origin, "upstream"): `schema.ts`, `register.ts` and
their tests; `view.ts`, `workflows/decide.ts` and `workflows/label-queries.integration.test.ts`
(a comment or fixture named a private engine; back to copies once upstream rewords them);
`workflows/place.ts` and `self-corrections/detect.ts` (a comment named a confidential word);
`signals/compute-job.ts` (no retired flag gate; the follow-on enqueues are seams; the outcome
reading runs only with `sentimentAnalysis` on, `outcomesEnabled`, where upstream reads it with
every run);
`signals/analysis-context.ts` (the L4 half of upstream's signals ledger module; the closed-turn
readers are `lib/ledger/closed-turns.ts`); `sweep-service.ts` (no gate, no organization read);
`workflows/decide-job.ts` and `decide.test.ts` (OpenAI only; the corpus from the runtime
catalog); `signals/integration-support.ts`, `signals/compute-job.integration.test.ts`,
`sweep.test.ts` and `workflows/fixed-order.test.ts` (no flag or page-model cases; the
compose-candidate case lands with the tool crafter); `signals/task-scores.integration.test.ts`
(the gate is the `evalGate` flag, set through the config). The page read models (`page-model*`,
`page-state*`, `tiles`, `flow-*`, `issue-examples`, `ledger-facts*`, `signals/claims-*`,
`signals/story`, the self-corrections page files) are `lib/views/health`; `turn-detail*`,
`turn-linked` and `linked-copy.test` (the turn page of Traces) are `lib/views/traces`; `replay*`
and `share/` are not part of this edition.

In `outcomes/`: `gate.ts`, `questions-gate.ts` and their tests (the switch is the core's
`sentimentAnalysis`, read through `featureEnabled`, with upstream's names and arguments);
`run-job.ts` (the engine is `composition.closedQuestions` while it is configured, else the
decision vendor through `decisions/closed-questions.ts`, where upstream built its client from the
environment); `ask.ts`, `question-content.ts`,
`search-runs.ts` (their limits are `traceOutcomes.*` in `web/src/config.ts`); `questions.ts` (a
comment); `ask.test.ts`, `ask-queries.integration.test.ts`, `model-read.test.ts`,
`model.integration.test.ts` (a neutral model id for the fake engine); `run.test.ts` (the ledger's
page type); `switch.integration.test.ts` (new: the job with the switch off and on). The page
files (`page-*`, `overview`, `example`, `completion-card`) are `lib/views/traces/sentiment` and
`lib/views/health/root-causes`.

In `hallucinations/`: `gate.ts` and its test (the switch is the core's `hallucinationDetection`,
read through `featureEnabled`, with upstream's names and arguments); `detect.test.ts` (neutral
names where fixtures named a customer); `run.test.ts` (the ledger's page type);
`switch.integration.test.ts` (new: the job behind the real gate with `FF_HALLUCINATION_DETECTION`
unset, `0` and `1`). The reading itself needs no core gate of its own: upstream's `run.ts` asks
its `enabled` dep first and returns null, so with the switch off nothing is loaded or written.
The page files (`page-*`, `paths`, `rate-card`, `turn-markers`) are `lib/views/health/hallucinations`.
