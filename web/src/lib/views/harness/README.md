# `lib/views/harness` (L6): the Harness optimizer

Learns from a project's traces and scores what it learned with the project's evals
([ADR-0039](../../../../../docs/adr/0039-harness-optimizer.md)). Behind the `harness` switch
(`FF_HARNESS`). Fixes remove problems; Harness makes the agent better.

A run trains one part, which a person chooses: `prompt` (GEPA edits a few lines of it) or `playbook` (ACE adds
lessons to it). The run takes the project's cases, trains the method, keeps at most one candidate, and
scores it beside the baseline on the same test cases. The other part is the live one in both arms, so
each gain is on top of what is live. A measurement (`measure.ts`) trains nothing: it says how much of the
overall score comes from each part.

## Adding or filling a method

1. Work in `methods/<id>.ts` (or a folder of that name) only. Its entry has the name, the candidate
   kind, the trainer and the model calls.
2. Implement `HarnessTrainer` (`trainer.ts`): `setup` gives the first state, and `propose` works on
   the next candidate. The state is plain JSON, because a run works in short jobs and keeps the state
   between them. A method only proposes: `train.ts` scores each candidate, decides when to stop and
   chooses the winner.
3. Learn from `context.train` (the training cases with the scores of their recorded answers),
   `context.hard` (the ones that score a candidate) and `context.attempts` (the candidates until now).
   Call a model with `context.complete(feature, request)`, at most one time in a step. Return
   `next: "continue"` to go on, `"wait"` to go on in a later job, `"candidate"` with a proposal, or
   `"end"` with the `reason`: a run with no candidate shows it.
4. Name it for its part in `methodOf` (`run-part.ts`).
5. Test it with a fake context. `tests/test-support.ts` has a dummy trainer.

## Adding an evaluator

Implement `HarnessEvaluator` in its own file, add its name to `EvaluatorKind` (`types.ts`), and add
it to `chooseEvaluator` and `evaluatorOf`. The training and the arms use it with no other change. One
that starts no sandbox run answers 0 from `sandboxRuns`, and can answer the score at once. One that
depends on what the traces have says so in `inspect`, before the training. `scoreKey` must change with
everything that can change a score, because a measurement uses a score with the same key again.

## The page

One page (`app/(console)/project/[projectId]/improvement/harness/harness-parts.tsx`) with three
addresses: the part that waits for a person, a part (`parts/<part>`) and a run (`<runId>`). It answers
in this order: what was trained, before and after, what changed, the proof, the full text. The method
and the statistics are only in the closed part, "How it was trained". A result that the test does not
prove has no green and no main button.

Under the two choices, one line (`HealingSwitch`) has the switch of the open part, how it goes, and the
monthly limit with what was used. The result to act on comes next, and below it live quality
(`LiveQuality`): one chart with a mark for each version that went live, and what Ratel saw, did and why.
The page of an older run has neither.

## Self-healing

A person turns a part on. From then on, without a person:

1. `live-scoring.ts` scores up to 200 live tasks a day with the approved eval rules.
2. `watch.ts` looks one time a day. `decide.ts` says if quality really fell, what stops a round, and which
   part the cause points at. It writes one decision, and starts at most one round.
3. The round trains and tests. A person approves the result, or copies it. When a model made up too many
   tool answers to judge a text, the round ends as "Not tested" (`untested.ts`), and only a copy is possible.
4. `sight.ts` sees when the new text is live and compares the live quality. When it is worse, it warns,
   and `way-back.ts` puts the version before back when a person asks.

Every limit of this is in `thresholds.ts`. All of them are first guesses.

## Files

| File | What it holds |
|---|---|
| `types.ts` | The words that the tables, the pipeline and the methods share: a case, a split, a variant, a score, a playbook |
| `trainer.ts` | The interface of a method, and what a method gets (`TrainerContext`) |
| `methods/` | The registry (`index.ts`) and one folder for each method: `gepa` (prompt) and `ace` (playbook) |
| `run-part.ts` | Pure: the method of a part (`methodOf`), the part of an older run (`partOfRun`), and the prompt that a run works on or why a prompt run has none (`promptBase`) |
| `train.ts` | The training of a run, the same for each method: judge the recorded answers, score each candidate on the hard cases, stop early, then check the best one on the saved hard cases and on the validation cases. At most 3 candidates and 60 agent answers |
| `plan.ts` | Pure: the numbers of that plan and its choices, which are the hard cases, the best candidate, and the looks of the test (20, 40 and 60 cases) with the rule that stops it. At most 180 agent answers a run |
| `small-edit.ts` | Pure: how much of the live text a candidate may change (`tooLarge`) |
| `cost-change.ts` | Pure: how much more an answer of the candidate costs, and the warning above 10% |
| `methods/gepa/` | GEPA. `trainer.ts` picks the best prompt until now and what the model reads, `reflect.ts` is the model call, which answers with a few edits |
| `methods/ace/` | ACE. `trainer.ts` reads the recorded runs batch by batch (reflect, curate), and the playbook after a batch is a candidate. `edits.ts` adds lessons inside the size limit, `prompts.ts` has the two model calls |
| `schema.ts` | `harness_runs`, `harness_candidates`, `harness_evaluations`, `harness_arm_results`, `harness_measurements`, `harness_shipments`, `harness_read_points`, `harness_hard_cases` (0170 to 0179), `harness_settings`, `harness_live_spend`, `harness_decisions`, `harness_live_texts` (0180 to 0182) |
| `queries.ts` | The reads and writes of a run and its candidates, the claim of one job, the spend that counts in the shared daily budget |
| `split.ts` | `splitCases` (pure): train, validation and test sets of the unread cases. A session is in one set, the test set (20 to 60 cases) is the newest sessions that no round learned from, and the round learns from at most 40 others, the failed ones first |
| `cases.ts` | The closed turns after the last finished round as cases, without the runs of a sandbox: frozen in an eval dataset when the project allows it, else without text. A round that Ratel starts takes only the recent days, when they have enough tasks. A run can use the split of an earlier run |
| `rounds.ts` | What a part keeps between its rounds: the point up to which its tasks are read (it moves only when a round finished), and the at most 20 hard cases that the live version repaired (saved when it ships) |
| `playbook.ts` | What a playbook may hold, and `variantText`: the prompt with the playbook as one fixed section. A part that a variant does not change is the live one. `withoutPlaybook` takes the section out of a recorded prompt, so it is never there two times |
| `evaluator.ts` | `HarnessEvaluator`: what scores a variant on cases. `chooseEvaluator` is the one place that decides it for a project |
| `sandbox-evaluator.ts` | The project's own agent as the evaluator: one eval run on the frozen cases for each look of the test, with the variant's text pinned |
| `evaluators/stand-in.ts` | Ratel's own agent as the evaluator, for a project with traces only: it runs each case on the replay loop of the eval gate, some in each job, and says how far the score can be trusted |
| `round-cost.ts` | What the agent answers of a run and of a measurement cost at most, for the page, the monthly limit and `list_harness_runs` |
| `thresholds.ts` | Every number that decides when Harness acts by itself |
| `rules.ts` | `approvedRules`: the eval rules of a project that a person made or approved |
| `settings.ts`, `settings-as-member.ts` | The switch of each part and the monthly limit: read and change |
| `rule-rates.ts` | How often each approved rule passes on live tasks, and the warning for a rule under the floor |
| `month-budget.ts` | What scoring and training used this month, the worst-case cost of a round, and `checkFunds` before one starts |
| `live-scoring.ts`, `metered-judge.ts` | The live tasks that Harness scores each day, and the cost of each judge call |
| `decide.ts` | Pure: a real drop, what blocks a round, and the part that the cause points at |
| `watch-facts.ts` | The scores behind that decision, and the pass rate of each day for the chart |
| `watch.ts` | `watchProject`: the look of the day, its decision, its round and its alert |
| `copied.ts` | Pure: whether the text in a trace is a copied prompt or playbook |
| `live-texts.ts` | The texts that are or were live: when, how Ratel knows, and what the comparison said |
| `sight.ts` | `lookAtLiveTexts`: sees a copied text in new traces, and compares the live quality |
| `way-back.ts` | `markLive` ("I put it live") and `takeBack` (the version before is live again) |
| `history.ts` | Pure: what Ratel saw, did and why in sentences, and the status line of a part |
| `self-healing.ts` | `loadSelfHealing`: the settings, the status, the chart and the history of the page. `loadHistory` is also in `list_harness_decisions` |
| `percent.ts` | `fmtPercent` |
| `evaluators/one-step.ts` | The score of one step of a long run, and which scorers can judge one. `eval-gate/one-step.ts` chooses the step and runs it |
| `evaluators/recordings.ts` | The recorded runs and their model calls, which the stand-in agent runs again |
| `recorded-prompt.ts` | `systemOf` (pure): the live prompt or a candidate in the system prompt that a trace recorded, also when the trace has an older version |
| `recorded-answers.ts` | The scores of the answers that the traces hold: a judge call for each case, one time in a run, and no agent run. `olderAnswersNote` says how many are from an older prompt or playbook |
| `variant-score.ts` | The score of a variant from its cases, the same for each evaluator |
| `batches.ts` | The scorings of the candidates while a run trains: each one is kept, and leaves enough sandbox runs for the arms |
| `arms.ts` | The two arms, `baseline` and the candidate: their budget, their start, their looks at 20, 40 and 60 cases, their results and the change in cost |
| `untested.ts` | A round that found nothing while a model made up many tool answers: when that is so, its words, and the next test to offer |
| `improved.ts` | The improved version of each part (the live one, else the one that waits), and the prompt from before Harness |
| `measure.ts` | What each part adds: `startMeasurement`, and `scoreVersions` for the four versions, which uses the scores of earlier runs again when the cases, texts, scorers and agent are the same |
| `shapley.ts` | Pure: the exact Shapley value of each part with its interval, for any number of parts |
| `shares.ts`, `shares-view.ts` | The numbers of the newest measurement for the page and `get_harness_shares`, and their words |
| `changed-cases.ts` | Pure: the cases that an arm made better or worse |
| `page-model.ts`, `page-load.ts` | One run on the Harness page: its reads, and what it shows in words. `gainOf` says what a run gained, on top of which live versions, if the test proves it, and how the cost of each answer changed. A test between two looks is a run that goes on, not a result |
| `home-model.ts` | Pure: the two choices at the top of the page, the proven results that wait for a person (`waitingRuns`), the part that is open first, the run that a part opens with (the one that waits, else the newest), and why no run can rewrite the prompt |
| `parts.ts` | The two parts and their names |
| `what-changed.ts` | Pure: the sentences or lessons that a new text has and the old one does not, and the other way round |
| `arm-answers.ts` | What the agent answered in each test case of an arm, and what each eval rule said. The text is read from where the evaluator keeps it (the `ref` of a stand-in arm, the trials of the eval runs, one for each look of the test), and only while the project lets Ratel read captured text |
| `proof.ts` | Pure: each test case with the question, both answers and both verdicts, the changed ones first (better, then worse) |
| `separation.ts` | Pure: whether two arms can be told apart (the exact sign test over the changed cases, with the stricter limit of a test with three looks) |
| `ship.ts` | "Approve and ship", one act: a prompt candidate is published with `publishPromptVersion` (one that is not in the Catalog cannot ship, and no candidate ships after the other part changed), a playbook becomes the one live playbook of the project. `withdrawPlaybook` takes it back. `livePlaybook` is what `GET /v1/agent-config` serves |
| `track.ts` | A live text on live traffic: the pass rate of the scorers in the 7 days before and after it went live, beside the prediction of its arm. Better, worse, no change or not enough data. `loadShownTrack` gives the page and MCP the result that `sight.ts` kept |
| `ship-as-member.ts` | "Approve and ship" and "Withdraw" of the page, for a signed-in member |
| `start-as-member.ts` | "Start a run" of the page, for a signed-in member |
| `paths.ts` | The addresses of the pages |
| `budget.ts` | The daily limit of sandbox runs, asked before a start |
| `pipeline.ts` | `createHarnessDeps`: the parts above as the dependencies of a run |
| `start.ts` | `startHarnessRun`: the refusals, the row and its job |
| `run.ts` | `advanceHarnessRun`: the pipeline, as far as it can go in one job |
| `model.ts` | One model call of a method, inside the cap of its feature and the daily budget |
| `queue.ts`, `register.ts` | The job `advance_harness_run`, and the drain step `harness_runs` that queues it again for each open run. `harness_live_scores`, `harness_watch` and `harness_live_texts` are the steps of self-healing |
| `gate.ts` | The `harness` switch |
| `wiring.ts` | The pipeline on the real database, models and evals |
