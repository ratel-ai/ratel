# Issue judge

A second reading of each stored session issue (`trace_session_issues`) by a model: is it real,
what causes it, what fixes it, and which steps of which sessions show it. A finding whose cause passed its check shows in the Session
issues list and the Panel (RC-2068, `shown.ts`); nothing else a model wrote shows. Behind `sessionIssueJudge` (`FF_SESSION_ISSUE_JUDGE`, off by default), read
for the project's organization through `gate.ts`. With the flag off, or with no model configured
for `session_issue_judge`, no job is queued and no model is called.

| File | What it holds |
|---|---|
| `schema.ts` | `session_issue_findings`: one finding per issue (kind and subject): its facts hash, the ids of the sessions the judge was shown (the check never asks them), verdict (`real`, `normal`, `unclear`), problem, cause, check question, fix, citations, model, spend, tier (`hypothesis` until the check supports the cause) and the check's counts. `session_issue_judge_calls`: each call reserved or made, with its amount, for the daily budget. Migration `0120` |
| `gate.ts` | `sessionIssueJudgeEnabled`: the flag, for the project's organization; off when it cannot be read |
| `judge.ts` | Pure. `pickIssues` (at most 10 a run: the rows to look at, then the issues with a cause and no fix, then the issues with a fix, the widest first in each; an issue whose facts hash did not change since its finding is skipped), `judgeSteps` (a session as the model sees it), `judgePrompt` (the facts, the catalog entries of its tools, up to 6 sessions; the sessions are data, not instructions), `JUDGE_SCHEMA` and `checkAnswer` (a citation outside the issue is dropped; an answer with none left is `unclear`) |
| `check.ts` | the check of a cause on the traces: the finding's `check` question, asked through the closed-question engine (`readings/trace-signals/outcomes/ask.ts`, its cache in `trace_workflow_verdicts`) on up to 20 sessions with the issue and 20 that call its tool without it, never one the finding records as read (not the issue's current examples, which later runs change). `checkPasses`: yes in at least 70% with the issue, at most a third of that rate without, at least 10 answered on each side. A pass stores tier `supported` and the counts; anything else stays `hypothesis`. `pendingChecks`: the real findings with a cause and no counts yet |
| `store.ts` | the candidates and the judged hashes; `reserveJudgeCall` (the call's worst case against the organization's daily budget, in `lockOrganizationSpend`), `settleJudgeCall`, `saveFinding` (a new finding replaces the old one), `judgeSpendSince` (the budget reader); `readIssueFinding` (an issue's finding, with `showCause`: true only for a real issue whose cause passed the check, and `normal`: a row the model read as the agent's usual way of working); `readIssueFindings` (the listed issues' findings in one query, by `kind:subject`) |
| `job.ts` | `judgeSessionIssuesJob` (the `judge_session_issues` handler: up to 10 issues judged, then up to 10 causes checked; a check the budget refuses, or with no question engine, waits for a later run) and `enqueueIssueJudge` (one waiting or running job per project) |
| `shown.ts` | Pure, client-safe. `shownFinding` (only a real finding whose cause passed its check, with its four counts, is shown), `checkSentence`, `FINDING_MARK` ("Written by Ratel's agent, checked on your traces"), `isLookAtRow` and `clipWords` |
| `register.ts` | the `judge_session_issues` registration, and the fills of `computeSeams.enqueueIssueJudge` (a signal run that stored the issues queues the judge) and `evalGateSeams.spendSince`, when the module loads |

**Budget.** Each call reserves its worst case (its prompt's bytes as input tokens, the longest
answer as output, at the model's price; $0.05 when the model has no price) under
`DAILY_ORG_BUDGET_USD`, shared with every other model-calling module of the organization. A call
the budget refuses is not made and nothing is stored for its issue: a later run judges it. A
failed call keeps its reservation, as the provider may have charged it. The call is recorded by
the model kit's providers (`trackModelCall`).

The check's asks are feature `session_issue_check` (a decision feature). One check reserves 80,000
input tokens at the engine's price ($0.004) under the same budget, and is settled at what it cost;
answers from the cache cost nothing.

**Content.** A step shows its tool, outcome, times and the error template. Where the project lets
content be read (`session-replay/runs.ts#contentOptIn`), it also shows what was asked, what was
searched for and the error as sent, cut to 300 characters. No prompt text and no message text is
stored: a finding holds the model's own words and ids.

**On the page.** With `sessionIssueJudge` on, `session-issues/page-load.ts` reads the listed issues'
findings in one query (`findings: true`); off, none is read. A row carries `finding` only when
`shownFinding` allows it. Its Panel then opens on the model's problem, its cause with the counts and
its fix, marked, cut to fit the 60 words before the fold (whole in "Details"); where the rules give
their own fix or cause, those come first and the finding is in "Details" only. A row "To look at"
the model read as `normal` leaves the list and the Pareto, and is counted and listed with the
held-back patterns (`withheld` reason `judged_normal`). `get_session_issues` carries the same
fields, under the content rule. A fix a model wrote is shown in the Panel only, never on Fixes.
