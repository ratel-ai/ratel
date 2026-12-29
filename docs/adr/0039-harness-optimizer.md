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
5. **A method never sees the test cases.** The pipeline gives it the train and validation cases, and
   refuses an evaluation of another case.
   The split is by session and by time: all turns of a session are in one set, and the test set is
   the newest sessions (30% of the cases). The run stores the split, so a later run can use it. A
   run with too few cases is refused and trains nothing. The runs of a sandbox are never cases. The
   text of a case is frozen in an eval dataset only when the project lets Ratel read captured text
   (`read_content`).
6. **Short jobs, saved state.** An evaluation takes minutes and a run takes hours. The job
   `advance_harness_run` goes as far as it can in two minutes and saves the method's state after each
   step. A drain step queues the job again each minute while the run is open. A step can run again
   after a process stops, so an evaluation is kept by its cases and variant and is paid one time.
7. **Money has three limits.** Each model call has a cap in the feature table (`maxCallUsd`). All
   calls count in the organization's one daily model budget (`evalGateSeams.spendSince`). Sandbox
   runs count in `sandbox_runs_per_day`.
8. **New tables only** (migration 0170): `harness_runs`, `harness_candidates`,
   `harness_evaluations` (the scorings that a training asked for) and `harness_arm_results`.

## Consequences

- A new method is one file and its model rows. It needs no change of the pipeline or the tables.
- A run needs a Catalog prompt, because a prompt candidate is a version of one. A prompt that lives
  only in code cannot be trained yet.
- With the switch off, no job runs and an open run stays where it is.
