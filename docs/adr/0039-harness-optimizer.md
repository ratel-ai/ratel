# 39. Harness: learn prompts and playbooks from traces, score them in arms

## Status

Accepted 2026-12-29. `web/src/lib/views/harness/`, behind the `harness` switch (`FF_HARNESS`).

## Context

Fixes (ADR-0030) repair one failure pattern at a time. A team also wants the agent to get better as
a whole: a stronger prompt, or lessons from past runs. Two known methods do this from traces, and
nobody knows in advance which one helps a given agent. So Ratel must run both on the same data and
compare them with the same measure.

## Decision

1. **One module, L6.** `views/harness` calls the evals (`views/evals`) and makes versions of Catalog
   prompts, so it cannot be in L5 `synthesis/`. Its first version learns prompts and playbooks only:
   no tool descriptions and no skills.
2. **One pipeline, many methods.** A method implements `HarnessTrainer` (`trainer.ts`), in the shape
   of Hermit's Evolver: `setup`, `step`, `finalize`. The registry (`methods/index.ts`) names the
   methods. The split, the candidates, the budget and the arms are the pipeline's and are the same
   for each method.
   - **GEPA** (`gepa`) rewrites the prompt: a model reads scored cases and proposes a new text.
   - **ACE** (`ace`) builds a playbook: one call reads runs and writes lessons (reflect), one call
     puts them in the playbook (curate).
3. **Two kinds of candidate, at most one for each method of a run.** `prompt` points at an
   unpublished `prompt_versions` row (`source = proposal`), so a person publishes it as any other
   candidate. `playbook` holds items with an id, a text, and a helpful and a harmful counter.
4. **Four arms on the same test cases.** `baseline` (the prompt as it is), `prompt` (the prompt
   candidate), `playbook` (the baseline with the playbook) and `both`. An arm with no candidate is
   not run. With no candidate at all, no arm runs. Each arm keeps its pass rate, its cost and its
   latency; what nothing measured is null, never 0.
   A playbook is one fixed section at the end of the system prompt, so both kinds of candidate are a
   text that the agent reads.
5. **One evaluator for the training and the arms.** `HarnessEvaluator` scores a variant on cases,
   and one function (`chooseEvaluator`) decides which one a project gets. The first runs the
   project's own agent: an eval run (`views/evals`) of the eval that the caller names, or of the one
   whose newest run read the prompt, on the frozen cases with the text pinned as a prompt version. A
   text that is not a candidate is an unpublished version only while its scoring is open. A trial
   whose agent did not read the pinned version is invalid: it says nothing about the variant.
   A project with no such eval, or without sandboxes, gets the stand-in agent (decision 10). A
   project without the consent to read text is refused.
6. **A method never sees the test cases.** The pipeline gives it the train and validation cases, and
   refuses an evaluation of another case.
   The split is by session and by time: all turns of a session are in one set, and the test set is
   the newest sessions (30% of the cases). The run stores the split, so a later run can use it. A
   run with too few cases is refused and trains nothing. The runs of a sandbox are never cases. The
   text of a case is frozen in an eval dataset only when the project lets Ratel read captured text
   (`read_content`).
7. **Short jobs, saved state.** An evaluation takes minutes and a run takes hours. The job
   `advance_harness_run` goes as far as it can in two minutes and saves the method's state after each
   step. A drain step queues the job again each minute while the run is open. A step can run again
   after a process stops, so an evaluation is kept by its cases and variant and is paid one time.
8. **Money has four limits.** Each model call has a cap in the feature table (`maxCallUsd`). GEPA
   and ACE may each use 5 USD for their own model calls in one training. A call starts only when its
   cap fits in what is left. After the call, only its real cost counts. A call that fails counts as
   its cap, because the vendor may charge it. All calls count in the organization's one daily model
   budget (`evalGateSeams.spendSince`). Sandbox runs count in `sandbox_runs_per_day`: a run whose
   arms do not fit is refused before any sandbox run starts, and a scoring of the training is refused
   when it would take the runs of the arms.
9. **New tables only** (migrations 0170 to 0173): `harness_runs`, `harness_candidates`,
   `harness_evaluations` (the scorings that a training asked for) and `harness_arm_results`.
10. **A stand-in agent for a project that sends only traces.** Ratel's own agent runs the cases on
    the replay loop of the eval gate (`eval-gate/replay.ts`), with the conversation, the system
    prompt, the tools and the model of the trace. A candidate replaces the text of the Catalog prompt
    in the recorded system prompt, and keeps the variable values and the text around it. When that
    text is not there, the candidate takes the place of the whole prompt, and the result says so.
    Nothing calls the project's agent or its tools: the recording answers a tool call that it has,
    and a model makes up the other answers.
    - Both evaluators score with `scoreRecord` (`views/evals`). A named eval gives its scorers. With
      no eval, one judge asks if the answer follows the instructions.
    - Both give a method the same evidence of a case (`caseScoreOf`): the answer, the broken rules
      with the question of each judge, and the tool calls with their results. Each part is cut.
    - Each result keeps the models, the share of made-up tool answers and the fidelity: how often the
      baseline took the recorded path. Under the eval gate's limit (`MIN_REPLAY_FIDELITY`, half of
      the cases), the run ends as `unreliable` and names no winner.
    - With no recorded system prompt, a method that rewrites the prompt does not run. The baseline
      and the playbook run, and the run says why. A project whose traces have no messages, or have
      tool calls and no tool definitions, is refused.
    - The model calls count in the daily model budget, at most 1 USD for each case. With the budget
      used, the run waits and goes on when there is room.
11. **A run without a Catalog prompt learns a playbook only.** The prompt columns of the run are null
    and its base text is empty (migration 0172). GEPA is refused at the start, with the advice to add
    the prompt to the Catalog.
    - The stand-in agent always scores such a run, also when the project has sandboxes: a sandbox
      gets a text only as a version of a Catalog prompt. A named eval still gives its scorers.
    - The baseline is the system prompt of each trace, unchanged. The playbook goes at its end. When
      the traces have no system prompt, the playbook is the whole prompt and the result says that the
      agent ran without its real one.
    - One such run is open at a time in a project. A run of a Catalog prompt can be open beside it.
12. **The share of each candidate.** With pass rates A (baseline), B (prompt), C (playbook) and D
    (both), the share of the prompt is half of (B - A) + (D - C) and the share of the playbook is half
    of (C - A) + (D - B), over the cases that are valid in all four arms, with a paired bootstrap
    interval. The two add up to D - A. With an arm missing there are no shares. Each arm keeps the
    result of each case (`case_results`, migration 0173) for this and for the list of cases that got
    worse.
13. **MCP operations** `start_harness_run`, `list_harness_runs` and `get_harness_run`, listed only with
    the switch on. The text of a candidate is learned from captured text, so a caller that may not
    read captured text gets the numbers without it.
14. **Approve and ship is one act of a person**, on the page and as `approve_harness_candidate`. The
    project agent cannot do it. `harness_shipments` (migration 0174) keeps each one.
    - A prompt candidate is published with `publishPromptVersion`, as a proposed prompt edit is
      (ADR-0030), and only on the version that the run improved. A prompt in code has no prompt
      candidate (decision 11), so there is no pull request.
    - A project has one live playbook. `GET /v1/agent-config` returns it as `playbook: { version,
      text }`, where `text` is the section to add at the end of the system prompt. The field is absent
      when there is none. A new approval replaces the live one, and one that ended can be approved again.
    - A person can withdraw the live playbook with nothing in its place (`withdraw_harness_playbook`).
      Its shipment stays, with the time it ended, so the measure on live traffic stops there.
    - A sandbox run with a pinned prompt gets no playbook: the pinned text is all that it tests.
    - The switch of one project does not take back an approved playbook. With Harness off for the
      whole deployment, the field is not served.
15. **A shipped candidate is measured on live traffic** (`track.ts`), on each read, with no job and no
    model call. The project's pass-or-fail scorers with results on both sides count, in the 7 days
    before and the 7 days after the ship. A run passes when each scorer that scored it passed.
    - A prompt counts only the runs that name its version: by the SDK, or by the text that ingest
      matched (ADR-0030). A playbook counts all runs from the ship time. Sandbox runs never count.
    - With both candidates of a run live, they are one change against the arm `both`.
    - The result comes after 20 scored runs or 7 days. It is `better` or `worse` only when the 95%
      interval of the difference (Newcombe) does not hold 0. Else it is `not_enough_data`.

## Consequences

- A new method is one file and its model rows. It needs no change of the pipeline or the tables.
- A prompt that lives only in code cannot be rewritten: a prompt candidate is a version of a Catalog
  prompt. Such a project can learn a playbook (decision 11).
- With the switch off, no job runs and an open run stays where it is.
