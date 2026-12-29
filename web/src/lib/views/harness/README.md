# `lib/views/harness` (L6): the Harness optimizer

Learns from a project's traces and scores what it learned with the project's evals
([ADR-0039](../../../../../docs/adr/0039-harness-optimizer.md)). Behind the `harness` switch
(`FF_HARNESS`). Fixes remove problems; Harness makes the agent better.

A run improves one Catalog prompt. It takes the project's cases, trains each method, keeps at most
one candidate for each method, and scores the candidates in arms on the same test cases.

## Adding or filling a method

1. Work in `methods/<id>.ts` (or a folder of that name) only. Its entry has the name, the candidate
   kind, the trainer and the model calls.
2. Implement `HarnessTrainer` (`trainer.ts`): `setup`, `step`, `finalize`. The state is plain JSON,
   because a run works in short jobs and keeps the state between them.
3. Call a model with `context.complete(feature, request)` and score a variant with
   `context.evaluate(cases, variant)`. When `evaluate` answers `pending`, keep the proposal in the
   state and return `next: "wait"`.
4. Test it with a fake context. `tests/support.ts` has a dummy trainer.

## Files

| File | What it holds |
|---|---|
| `types.ts` | The words that the tables, the pipeline and the methods share: a case, a split, a variant, a score, a playbook |
| `trainer.ts` | The interface of a method, and what a method gets (`TrainerContext`) |
| `methods/` | The registry (`index.ts`) and one file for each method: `gepa` (prompt) and `ace` (playbook). `trainer: null` is a method that is not built |
| `schema.ts` | `harness_runs`, `harness_candidates`, `harness_evaluations`, `harness_arm_results` (migration 0170) |
| `queries.ts` | The reads and writes of a run and its candidates, the claim of one job, the spend that counts in the shared daily budget |
| `split.ts` | `splitCases` (pure): train, validation and test sets. A session is in one set, the test set is the newest sessions, and the seed picks the validation sessions |
| `cases.ts` | The newest closed turns as cases, without the runs of a sandbox: frozen in an eval dataset when the project allows it, else without text. A run can use the split of an earlier run |
| `playbook.ts` | What a playbook may hold |
| `start.ts` | `startHarnessRun`: the refusals, the row and its job |
| `run.ts` | `advanceHarnessRun`: the pipeline, as far as it can go in one job |
| `model.ts` | One model call of a method, inside the cap of its feature and the daily budget |
| `queue.ts`, `register.ts` | The job `advance_harness_run`, and the drain step `harness_runs` that queues it again for each open run |
| `gate.ts` | The `harness` switch |
| `wiring.ts` | The pipeline on the real database, models and evals |
