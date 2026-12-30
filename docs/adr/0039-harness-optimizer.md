# 39. Harness: learn prompts and playbooks from traces, score them in arms

## Status

Accepted 2026-12-29. `web/src/lib/views/harness/`, behind the `harness` switch (`FF_HARNESS`).

## Context

Fixes (ADR-0030) repair one failure pattern at a time. A team also wants the agent to get better as
a whole: a stronger prompt, or lessons from past runs. Two known methods do this from traces, and
the first test ([harness-first-run.md](../harness-first-run.md)) ran both on the same data.
With the new prompt in place, the playbook added nothing, and the run paid for two methods.

## Decision

1. **One module, L6.** `views/harness` calls the evals (`views/evals`) and makes versions of Catalog
   prompts, so it cannot be in L5 `synthesis/`. Its first version learns prompts and playbooks only:
   no tool descriptions and no skills.
2. **One pipeline, one method for each run.** A method implements `HarnessTrainer`
   (`trainer.ts`): it only proposes candidates (`setup`, `propose`). The registry
   (`methods/index.ts`) names the methods. The split, the scores, the choice of the winner, the
   budget and the arms are the pipeline's and are the same for each method.
   - **GEPA** (`gepa`) edits the prompt: a model reads the best prompt until now with the hard cases
     that it fails, and the last try with the cases that it broke, and changes a few lines.
   - **ACE** (`ace`) builds a playbook: one call reads a recorded run and writes lessons (reflect),
     one call for each 4 runs puts at most 3 new ones in the playbook (curate). The playbook after each 4
     runs is a candidate. The recorded runs had no playbook, so nothing counts which lesson helped.
   **A person chooses the part, and the part says the method**: the prompt gives GEPA, the playbook
   gives ACE. The run keeps the part (`harness_runs.part`, migration 0176), and nothing picks one for
   the person: not the page and not the MCP operation. The first version picked the method by itself,
   so a project with a prompt could never have a playbook. One run trains one part, so each gain has
   one cause (`run-part.ts`).
   - A prompt run improves the Catalog prompt that it names. With no Catalog prompt, Ratel reads the
     system prompts of the traces. When one text is in at least 80% of the cases that can run, that
     text is the base text. With less, a candidate would take the place of whole prompts and lose the
     values in them, so the run is refused and points to the playbook. So is a prompt run on traces
     with no system prompt: nothing can score a new prompt against the old one.
   - A playbook run needs no prompt. When the project has exactly one live Catalog prompt, the run
     takes it with no question, because the lessons go after it.
   - One run is open at a time for the same agent, whichever part it trains: two would hide which one
     helped. Only prompt runs of two different prompts can be open together.
3. **Two kinds of candidate, at most one for each run.** `prompt` points at an unpublished
   `prompt_versions` row (`source = proposal`), so a person publishes it as any other candidate. With
   no Catalog prompt it keeps its text itself (`prompt_text`, migration 0175). `playbook` holds items
   with an id, a text, and a helpful and a harmful counter. ACE leaves the counters at 0.
4. **Two arms on the same test cases.** `baseline` (what is live when the run starts) and the
   candidate: `prompt` (the new prompt) or `playbook` (the new playbook). The other part is the live one
   in both arms and in the training, so the gain is on top of it. The run keeps what was live
   (`base_text`, `base_playbook`). An ACE run goes on from the live playbook, and its candidate takes
   the place of it.
   A trace can be older than what is live, or have the live playbook already. So the stand-in agent
   takes a playbook section out of the recorded prompt, puts the live prompt in place of an older
   version of it, and adds the playbook one time (`systemOf`, `withoutPlaybook`). A sandbox gets both
   parts as one pinned text. With no candidate, no arm runs. Each
   arm keeps its pass rate, its cost, its latency and the result of each case (`case_results`,
   migration 0173); what nothing measured is null, never 0. It also keeps the mean tokens of an answer,
   and the candidate keeps the change in the cost of an answer (`cost_change`, migration 0179): in
   dollars when both arms have them, else in tokens. The stand-in agent counts its tokens. A sandbox
   gives only the dollars. More than 10% is a warning in the notes of the run, and refuses nothing.
   A playbook is one fixed section at the end of the system prompt, so both kinds of candidate are a
   text that the agent reads.
5. **One evaluator for the training and the arms.** `HarnessEvaluator` scores a variant on cases,
   and one function (`chooseEvaluator`) decides which one a project gets. The first runs the
   project's own agent: an eval run (`views/evals`) of the eval that the caller names, or of the one
   whose newest run read the prompt, on the frozen cases with the text pinned as a prompt version. A
   text that is not a candidate is an unpublished version only while its scoring is open. A trial
   whose agent did not read the pinned version is invalid: it says nothing about the variant. Each
   case runs one time, also when the eval asks for more trials: more cases tell more.
   A project with no such eval, or without sandboxes, gets the stand-in agent (decision 10). A
   project without the consent to read text is refused.
   The training does not run the baseline again. The traces hold the answers of the agent, so
   the scorers of the run read those (`recorded-answers.ts`): it costs a judge call and no agent
   answer, each case is scored one time in a run, and the judge calls count in the daily model
   budget. The limit of this: a recorded answer comes from the real agent, and the answer of a
   candidate can come from the stand-in agent. So recorded scores only find failures and choose
   cases, and the final test always runs the baseline again beside the candidate. An answer that an
   older prompt or playbook made is used too, and a note of the run says how many there are: a
   candidate that beats them can owe that to the part that changed since.
6. **A method never sees the test cases or the validation cases.** The pipeline gives it the training
   cases with the scores of their recorded answers, and the scores of its own candidates.
   The split is by session and by time: all turns of a session are in one set, and the test set is
   the newest sessions that no round of the part learned from. A round chooses from the newest 200 turns
   that are not read yet (decision 17). The test set is 60% of them, at least 20 and at most 60. Of the
   others, the round learns from at most 40: the ones that failed first, and then the newest. At most
   half of those validate, at most 20, and the rest is for training. With fewer than 20 to test, 5 to
   train or 3 to validate, the run is refused and trains nothing. A whole session can push a set over its
   limit: the oldest cases over it are in no set. The run stores the split, so a later run can use it. The
   runs of a sandbox are never cases. The text of a case is frozen in an eval dataset only when the
   project lets Ratel read captured text (`read_content`).
7. **One training plan, with small edits and early stops** (`train.ts`, `plan.ts`, `small-edit.ts`). An
   agent answer is the most expensive part of a run, so only a candidate that looks good gets many. A
   run uses at most 60 agent answers to train and 120 to test, 180 together. The first version used up
   to 470, and the second up to 240.
   1. Score the recorded answers of the training and the validation cases (decision 5).
   2. Choose 10 hard cases: training cases that failed, filled up with ones that passed. The seed
      decides. All candidates get the same 10.
   3. Ask the method for a candidate and score it on the 10 cases with new answers, up to 3 times.
      Stop when a candidate fails none of them.
   4. Only the best one goes on, and only when it passes more of the 10 cases than the recorded answers.
   5. Run it on the saved hard cases (decision 17). It must pass each one. An agent does not answer the
      same each time, so a case that fails gets one second try, while there is room for it. A case that
      fails both times is broken: the run ends with no candidate and says how many cases it broke.
   6. Run it on the validation cases. The split chose those with no look at a result, so a candidate
      that was only lucky on the hard cases does not win. It must pass more of them than the recorded
      answers did. Steps 5 and 6 use at most 30 answers together: more saved cases leave fewer
      validation cases, and never fewer than 3.
   7. The final test runs the baseline and the candidate on the test cases, both with new answers.

   **A candidate is a small edit of the live text.** A person can read what changed, and the candidate
   keeps what the live text learned before. A new prompt keeps at least 80% of the live words in their
   order, and adds at most 150 words, or 30% of the live words when that is more. A new playbook keeps
   each live lesson and adds at most 9: 3 for each candidate. The limit counts from the live text, also
   when a candidate starts from an earlier one, so a row of small edits is never a rewrite. GEPA asks for
   at most 5 edits (a text to find and its new text), and tells the model why it refused an answer. The
   pipeline checks the limit again for each method. These numbers are a first choice: no data chose them.

   **The test looks at its result after 20, 40 and 60 cases.** Both arms run the same cases, in an order
   that the seed decides. The test stops when the difference is proven, when the cases that are left
   cannot prove a gain, or when the candidate does not lead after 40. So a result that is clear after 20
   uses at most 100 agent answers in the whole run. Each look is one more chance to be wrong, so each one
   has the stricter limit of 2.21% in place of 5% (the limit of Pocock for three looks). For example, 6
   improved and 0 regressed is not enough, and 7 and 0 is. A simulation in `looks.test.ts` shows that a
   candidate with no real gain wins in at most 5% of the tests. All verdicts use this one limit, also
   those of older runs with one look.

   When no recorded answer fails in the training cases, or none fails in the validation cases, the run
   ends before it asks the agent or the method's model. The run page says how many agent answers a run
   used. When the test is too small to prove the gain that it shows, the page says that too, with the
   number of cases that must improve (the sign test).
8. **Short jobs, saved state, four limits of money.** An evaluation takes minutes and a run takes
   hours. The job `advance_harness_run` goes as far as it can in two minutes and saves the state after
   each step. A drain step queues the job again each minute while the run is open. A run keeps its
   candidates, and each score by its cases and its text. The stand-in agent saves each answer when it
   has it. So a job that stops and runs again pays for no kept answer a second time.
   Each model call has a cap in the feature table (`maxCallUsd`). The method of a run may use 5 USD
   for its own model calls. A call starts only when its cap fits in what is left. After the call, only
   its real cost counts. A call that fails counts as its cap, because the vendor may charge it. All
   calls count in the organization's one daily model budget (`evalGateSeams.spendSince`). Sandbox runs
   count in `sandbox_runs_per_day`: a run whose arms do not fit is refused before any sandbox run
   starts, and a scoring of the training is refused when it would take the runs of the arms.
9. **New tables only** (migrations 0170 to 0182): `harness_runs`, `harness_candidates`,
   `harness_evaluations` (the scorings that a training or a measurement asked for),
   `harness_arm_results`, `harness_measurements`, `harness_shipments`, `harness_read_points`,
   `harness_hard_cases`, `harness_settings`, `harness_live_spend`, `harness_decisions` and
   `harness_live_texts`.
10. **A stand-in agent for a project that sends only traces.** Ratel's own agent runs the cases on
    the replay loop of the eval gate (`eval-gate/replay.ts`), with the conversation, the system
    prompt, the tools and the model of the trace. A candidate replaces the base text of
    the run in the recorded system prompt, and keeps the variable values and the text around it. When
    that text is not there, the candidate takes the place of the whole prompt, and the result says so.
    Nothing calls the project's agent or its tools: the recording answers a tool call that it has,
    and a model makes up the other answers.
    - A run of more than 6 model calls (`MAX_FULL_CALLS`) replays one step in place of the whole task,
      and costs one agent call for each variant. The step is the model call just before the first tool
      error, or the last call when no tool failed. Only the recording chooses it, so each variant gets
      the same step. No tool runs. The judge reads the calls before the step and the new step. The
      recorded answers of training get the same rule.
    - A one-step score says that the next action is better. It does not say that the whole task
      succeeds, so the result says how many cases were scored that way. A check, and a case with an
      expected answer, need the end of the task: these cases replay in full and a note says so.
    - Both evaluators score with `scoreRecord` (`views/evals`). A named eval gives its scorers. With
      no eval, one judge asks if the answer follows the instructions.
    - Both give a method the same evidence of a case (`caseScoreOf`): the answer, the broken rules
      with the question of each judge, and the tool calls with their results. Each part is cut.
    - Each result keeps the models, the share of made-up tool answers and the fidelity: how often the
      baseline took the recorded path. Under the eval gate's limit (`MIN_REPLAY_FIDELITY`, half of
      the cases), the run ends as `unreliable` and names no winner.
    - A project whose traces have no messages, or have tool calls and no tool definitions, is refused.
    - The model calls count in the daily model budget, at most 1 USD for each case. With the budget
      used, the run waits and goes on when there is room.
11. **A run without a Catalog prompt.** The prompt columns of the run are null (migration 0172). Its base
    text is the prompt that the traces share, or empty when they share none (decision 2).
    - The stand-in agent always scores such a run, also when the project has sandboxes: a sandbox
      gets a text only as a version of a Catalog prompt. A named eval still gives its scorers.
    - The baseline is the system prompt of each trace, with the live playbook when there is one. A
      playbook goes at its end. When
      the traces have no system prompt, the playbook is the whole prompt and the result says that the
      agent ran without its real one.
12. **SHAP values say what each part adds, in a measurement of its own** (`shapley.ts`, `measure.ts`,
    `shares.ts`; migration 0177). A run has one candidate, and its gain is on top of what was live then,
    so the gains of two runs do not add up. The first version scored a fourth arm in each run to split
    the gain. It made each run twice as expensive. Now a person starts a measurement, when both parts have
    an improved version: the one that is live, else the one that waits and passed more cases than before.
    - It scores four versions on the same test cases, at most 60: the prompt from before Harness with
      no playbook, the new prompt only, the new playbook only, and both.
    - The share of a part is its exact Shapley value: the mean of what it adds over each order of the
      parts. With two parts, it is the mean of what it adds alone and what it adds to the other. The
      shares add up to the whole gain. A harmful part has a negative share. The function takes a list of
      parts, so a third one (skills, for example) needs no new math, but n parts need 2^n versions.
      Each interval is a paired bootstrap over the cases. When it contains 0, the page says that the
      test cannot tell. The page also shows what each part adds with the other one in place, because
      a part can have a good share and add nothing now.
    - A measurement trains nothing. Its cases are from sessions that no training of the project used.
      They are the test cases of the newest run, or the newest such turns when these are more.
    - It needs at most 240 agent answers. A score of an earlier run is used again only for the same case
      with the same `score_key`: one hash of the evaluator, its scorers, the judge, the agent (the sandbox
      version) and the text. An arm from before this column, and a run that is not reliable, give none.
    - A measurement is a row of `harness_runs` with `kind = 'measurement'`, so it has the same job,
      budget and claim, and never goes on beside a run. `harness_measurements` has its versions.
    - The values are marked out of date when a part changes later. With one improved part, the page
      shows the gain of its run and no SHAP values.
    - The values are about the test cases. They say nothing about live traffic: decision 15 does.
13. **Every action of the page is an MCP operation**, listed only with the switch on: start, list and
    read a run, measure the parts and read their shares, approve, withdraw, say that a copied text is
    live, take it back, read and change the settings, and read the decisions with the history. The text
    of a candidate is learned from captured text, so a caller that may not read captured text gets the
    numbers without it.
    - `list_harness_runs` and the page say what the 180 agent answers cost at most, from the mean cost
      of a recorded turn, or say that it is not known.
    - The first version also gave advice: whether a new run is worth its cost. Decision 19 took its
      place, because Ratel now decides that itself and the history says why.
14. **Approve and ship is one act of a person**, on the page and as `approve_harness_candidate`. The
    project agent cannot do it. `harness_shipments` (migration 0174) keeps each one.
    - A prompt candidate is published with `publishPromptVersion`, as a proposed prompt edit is
      (ADR-0030), and only on the version that the run improved, with the playbook that the run had. A prompt that is not in the Catalog
      cannot ship from here: a person copies the text, or adds the prompt to the Catalog.
    - A playbook ships only while the prompt of its run is still live. When a part ships, the open
      candidates of the other part are out of date: their scores are about an older agent. They show
      why, and a new run is needed. A playbook does not go out of date with another playbook, because
      it takes its place whole.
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
    - The result comes after 20 scored runs or 7 days. It is `better` or `worse` only when the interval
      of the difference (Newcombe) does not hold 0. Else it is `no_change`, or `not_enough_data` with
      fewer than 20 scored runs. Decision 20 says when Ratel looks and what it does then.
16. **The page shows a result, not a method.** An earlier version was a map of the whole agent. People
    could not see what to do on it. Now the page has two choices, the prompt and the playbook, and opens
    with the one whose result waits for a person.
    - The order is: what was trained, before and after, Approve or Copy, live quality, what changed, the
      proof with both answers of each test case, the full text. The method and the statistics are closed.
    - The switch and the monthly limit are one line above the result, so Copy stays on the first screen.
    - A gain that the test does not prove is never green, and an unreliable result says so first.
    - The history has no line for a normal day, and none for a day that only waits for something that it
      says already. A chart point needs 5 scored tasks, and a gap of more than 4 days breaks the line.
17. **A round reads only what is new, and remembers what was hard** (`rounds.ts`, migration 0178).
    - `harness_read_points` keeps, for each part, the end of the newest task that a finished round read.
      The next round reads only later tasks. The prompt part is one Catalog prompt: two prompts of a
      project do not share a point.
    - A round that was refused or that failed does not move the point. Neither does one that ended
      before it scored a candidate, because its model failed or a budget was used. The next round reads
      those tasks again, and none of them that a training saw can test.
    - `harness_hard_cases` keeps at most 20 cases for each part: test cases that failed before, and that
      the version which a person accepted repaired. They are saved when it ships, and the oldest make
      room. They come from the test, so no training of the part learned from them, and no method reads
      them. The table has no text: it points at the frozen row in the eval dataset.
    - The saved cases count only while the version that repaired them is live. After a change by hand
      or a withdrawal, the round does not check them, and its notes say so.
18. **A person turns a part on, with a monthly limit** (`settings.ts`, `month-budget.ts`,
    `live-scoring.ts`; migration 0180). Both parts are off by default.
    - A part needs 3 approved eval rules: a person made or changed them, they are on, and they answer pass
      or fail for every task. With one rule, a text can learn to please that rule only. A project with no
      prompt can turn on only the playbook.
    - The limit is 25 USD until a person changes it. It counts live scoring and training of the UTC
      month together, also the rounds that a person starts. A round starts only when its worst case fits
      in what is left. The daily limits stay.
    - **The size of the tracking is fixed: 200 live tasks a day**, spread over the day, the same tasks
      for each rule. A percentage would cost a busy project much more and tell a small one nothing. A score
      that the project's own scorer made already is used again. With both parts off, Ratel scores none.
    - An edition can refuse a round through a port (`contracts/harness-training.ts`). The open-source
      default allows it.
19. **Ratel starts a round only after a real drop, and only when a text can repair it** (`decide.ts`,
    `watch.ts`; migration 0181). It looks one time a day and writes one decision, also when it does nothing.
    - It compares the last 7 days with the 28 days before. A rule fell when it is at least 5 points lower
      or under 80%, on at least 40 tasks, and chance does not explain it (99%). 20 similar failures since
      the last round start one too, when that place also fails more than the rest.
    - Tool errors that rose, another model or other tools block the round. Training would learn from a
      fault that a text cannot repair.
    - Failures in one topic or tool (60% of them) point at the playbook. Failures across them point at the
      prompt.
    - One round in 7 days for each part, and one open at a time. After two rounds with no gain Ratel stops,
      until something changes. No round starts while a result waits or a new text is compared.
    - A round that Ratel starts learns and tests on the days of the drop, when they have at least 40
      tasks. With all unread tasks, a small project would train on the healthy days before it. A round of a
      person still reads all of them.
    - With a cost that is not known, only a person starts a round.
    - These numbers are first guesses in one file (`thresholds.ts`). No real project chose them.
20. **Ratel sees a new text go live, compares, and offers the way back** (`sight.ts`, `live-texts.ts`,
    `way-back.ts`; migration 0182).
    - Many teams copy the text into their own code. So Ratel looks for it in new traces: 3 tasks with at
      least 90% of its words make it live. A person can also say so.
    - A look before the 7 days are over needs 99% to say better or worse. The last look needs 95%.
    - The look keeps its result with the live text. The history, the status line, "On live traffic" and the
      MCP answers all read that one, so two texts of a page never give two results.
    - When live quality is worse, Ratel warns, and starts no round while that text is live. **It never
      puts a text live and never takes one back by itself**: a person does both. For a copied text, the page
      gives the text from before to copy.
21. **A rule reads the same thing on a live task and in a test** (`contracts/eval-judge-evidence.ts`,
    `scorers/judge.ts`; ClickHouse migration 0015). The live judge read only the input and the output, so
    it failed replies that did open a ticket.
    - One builder makes the text for both judges. The live judge gets 8,000 characters for all tool calls
      together, and an eval 100,000. Each name stays visible, and a failed call has a mark.
    - A new judge reads the tool calls. One from before keeps its reading until a person saves it or turns
      a part on. The page and the MCP answer say so at that moment.
    - Each score keeps what its judge read. Harness compares only scores of the present reading. An alert
      on a scorer waits until its window has scores of one reading. Both say why they wait.
    - Limit: an old judge that a person turns on again while a part is on keeps its reading until a save.
      The page names it.
22. **A rule that fails often is named before Ratel acts on it** (`rule-rates.ts`). Ratel starts a round
    for a rule under 80%, also on a healthy agent when the rule is too strict. Ratel cannot know which one
    it is, so a person must look.
    - The dialog that turns a part on names each rule under 80%, with its rate, its scored tasks and a link
      to change it. The person can still turn the part on. While the part is on, the page has one line that
      opens the same details. It never moves the result. The MCP answer has the same rates.
    - A rate counts only the scores of the present reading of the judge (decision 21) in the last 35 days,
      since the last edit of the rule and since the live prompt or playbook last changed. It needs 40 scored
      tasks, the least that Ratel acts on. With fewer, the dialog says that it is not known, and the page
      says nothing.
    - With such a rule, the status does not say that quality is normal, also when chance can explain the
      rate and Ratel starts no round.

23. **A result that the test could not judge is shown as "Not tested", and is not "no gain"**
    (`untested.ts`). The stand-in agent of Ratel cannot know a new fact: a model makes up each tool answer
    that the traces do not have. So a lesson that sends the agent to a new fact looks useless.
    - When a round of the stand-in agent finds nothing better, and a model made up 30% or more of the tool
      answers, the run ends as `untested`. 30% is a first guess in `thresholds.ts`.
    - **A person sees the best version of that round, marked "Not tested".** To hide it loses a text that can
      help. To advise it breaks the rule that each advised text passed a test. So there is no score and no
      advice, and a person cannot approve it. They can copy it. The MCP answer says the same.
    - The page offers the test that can judge it: the project's own agent in a sandbox. When that agent
      cannot run yet, the page says what is missing.
    - Its cases are not read, so a later round can learn from them. It does not count as a round without a
      gain. Ratel starts no new round for the same failures until a person starts one, the prompt, the
      playbook or the rules change, or the own agent can run.
    - When the tool answers were real and nothing was better, the result stays "Nothing better found". It
      then also says that the agent can miss a fact that no text can give.
    - Limit: a stand-in round that does find a better version is offered as before, also with many made-up
      answers. The page shows how many.

## Consequences

- A new method is one folder, its model rows and an entry in `methodOf`.
- After a ship, a new run is best when the traces come from the new agent. Before that, the training
  compares with older answers, and a stand-in agent can leave the path of the traces: the run says so.
- A prompt that lives only in code can be rewritten when the traces share it, but Ratel cannot put
  the new text live (decision 14).
- With the switch off, no job runs and an open run stays where it is.
