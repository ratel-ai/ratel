# Issue judge

A second reading of each stored session issue (`trace_session_issues`) by a model: is it real,
what causes it, what fixes it, and which steps of which sessions show it. Backend only: nothing
shows in the UI yet. Behind `sessionIssueJudge` (`FF_SESSION_ISSUE_JUDGE`, off by default), read
for the project's organization through `gate.ts`. With the flag off, or with no model configured
for `session_issue_judge`, no job is queued and no model is called.

| File | What it holds |
|---|---|
| `schema.ts` | `session_issue_findings`: one finding per issue (kind and subject): its facts hash, verdict (`real`, `normal`, `unclear`), problem, cause, check question, fix, citations, model, spend, tier (`hypothesis` until the check supports the cause) and the check's counts. `session_issue_judge_calls`: each call reserved or made, with its amount, for the daily budget. Migration `0120` |
| `gate.ts` | `sessionIssueJudgeEnabled`: the flag, for the project's organization; off when it cannot be read |
| `judge.ts` | Pure. `pickIssues` (at most 10 a run: the rows to look at, then the issues with a cause and no fix, then the issues with a fix, the widest first in each; an issue whose facts hash did not change since its finding is skipped), `judgeSteps` (a session as the model sees it), `judgePrompt` (the facts, the catalog entries of its tools, up to 6 sessions; the sessions are data, not instructions), `JUDGE_SCHEMA` and `checkAnswer` (a citation outside the issue is dropped; an answer with none left is `unclear`) |
| `store.ts` | the candidates and the judged hashes; `reserveJudgeCall` (the call's worst case against the organization's daily budget, in `lockOrganizationSpend`), `settleJudgeCall`, `saveFinding` (a new finding replaces the old one), `judgeSpendSince` (the budget reader) |
| `job.ts` | `judgeSessionIssuesJob` (the `judge_session_issues` handler) and `enqueueIssueJudge` (one waiting or running job per project) |
| `register.ts` | the `judge_session_issues` registration, and the fills of `computeSeams.enqueueIssueJudge` (a signal run that stored the issues queues the judge) and `evalGateSeams.spendSince`, when the module loads |

**Budget.** Each call reserves its worst case (its prompt's bytes as input tokens, the longest
answer as output, at the model's price; $0.05 when the model has no price) under
`DAILY_ORG_BUDGET_USD`, shared with every other model-calling module of the organization. A call
the budget refuses is not made and nothing is stored for its issue: a later run judges it. A
failed call keeps its reservation, as the provider may have charged it. The call is recorded by
the model kit's providers (`trackModelCall`).

**Content.** A step shows its tool, outcome, times and the error template. Where the project lets
content be read (`session-replay/runs.ts#contentOptIn`), it also shows what was asked, what was
searched for and the error as sent, cut to 300 characters. No prompt text and no message text is
stored: a finding holds the model's own words and ids.
