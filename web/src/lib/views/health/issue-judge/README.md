# Issue judge

A second reading of each stored session issue (`trace_session_issues`) by a model: is it real,
what causes it, what fixes it, and which steps of which sessions show it. A finding whose cause passed its check shows in the Session
issues list and the Panel (RC-2068, `shown.ts`); nothing else a model wrote shows. Behind `sessionIssueJudge` (`FF_SESSION_ISSUE_JUDGE`, off by default), read
for the project's organization through `gate.ts`. With the flag off, or with no model configured
for `session_issue_judge`, no job is queued and no model is called.

| File | What it holds |
|---|---|
| `schema.ts` | `session_issue_findings`: one finding per issue (kind and subject): its facts hash, the ids of the sessions the judge was shown (the check never asks them), verdict (`real`, `normal`, `unclear`), problem, cause, check question, fix, citations, model, spend, tier (`hypothesis` until the check supports the cause) and the check's counts. `session_issue_judge_calls`: each call reserved or made, with its amount, for the daily budget. Migration `0132` |
| `gate.ts` | `sessionIssueJudgeEnabled`: the flag, for the project's organization; off when it cannot be read |
| `judge.ts` | Pure. `pickIssues` (at most 10 a run: the rows to look at, then the issues with a cause and no fix, then the issues with a fix, the widest first in each; an issue whose facts hash did not change since its finding is skipped), `judgeSteps` (a session as the model sees it), `judgePrompt` (the facts, the catalog entries of its tools, up to 6 sessions; the sessions are data, not instructions), `JUDGE_SCHEMA` and `checkAnswer` (a citation outside the issue is dropped; an answer with none left is `unclear`) |
| `check.ts` | the check of a cause on the traces: the finding's `check` question, asked through the closed-question engine (`readings/trace-signals/outcomes/ask.ts`, its cache in `trace_workflow_verdicts`) on up to 20 sessions with the issue and 20 that call its tool without it, never one the finding records as read (not the issue's current examples, which later runs change). `checkPasses`: yes in at least 70% with the issue, at most a third of that rate without, at least 10 answered on each side. A pass stores tier `supported` and the counts; anything else stays `hypothesis`. With fewer than 10 sessions on a side it cannot pass, so nothing is asked or reserved: `hypothesis` with empty counts (`too_few`), not checked again until a new finding. `pendingChecks`: the real findings with a cause and no counts yet |
| `store.ts` | the candidates and the judged hashes; `reserveJudgeCall` (the call's worst case against the organization's daily budget, in `lockOrganizationSpend`), `settleJudgeCall`, `saveFinding` (a new finding replaces the old one), `judgeSpendSince` (the budget reader); `readIssueFinding` (an issue's finding, with `showCause`: true only for a real issue whose cause passed the check, and `normal`: a row the model read as the agent's usual way of working); `readIssueFindings` (the listed issues' findings in one query, by `kind:subject`) |
| `job.ts` | `judgeSessionIssuesJob` (the `judge_session_issues` handler: first the reads of runs when `sessionIssueReads` is on, then, with `sessionIssueJudge` on, up to 10 issues judged and up to 10 causes checked; a check the budget refuses, or with no question engine, waits for a later run) and `enqueueIssueJudge` (one waiting or running job per project, queued for the judge or for the reads alone; the look and the insert hold a per-project advisory lock, so two callers at once queue one job) |
| `shown.ts` | Pure, client-safe. `shownFinding` (only a real finding whose cause passed its check, with its four counts, is shown), `checkSentence`, `FINDING_MARK` ("Written by Ratel's agent, checked on your traces"), `isLookAtRow` and `clipWords` |
| `read-questions.ts` | Pure. The four fixed yes or no questions about a run (RC-2069), general in wording (no customer, tool or domain), their groups (Errors; Agent confusion), the bounds (true in at least 5 sessions and 5% of the runs answered), `MODEL_READ_KIND` (`model_read`) and `ReadIssueRow` |
| `reads.ts` | The reads of runs, behind `sessionIssueReads` and for projects that allow content only: the window's runs that failed or ended without an answer first, then a fixed sample (`listReadRuns`), at most `READ_MAX_RUNS` runs and `READ_MAX_ASKS` asks (never above `TRACE_OUTCOMES_MAX_ASKS`), asked through the closed-question engine and its cache under the daily budget (one reservation, `purpose` `check`, subject `reads`); a question that passes is stored in `trace_session_issues` (kind `model_read`, subject the question's id, Hypothesis, no cause, no fix, `metrics.readYes`/`readAsked`), one that no longer passes is resolved. A rule's write never counts a miss against these rows |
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

**Reads on the page.** With `sessionIssueReads` on, the Session issues page lists the stored
`model_read` rows under "Read by a model" (`ReadIssues.tsx`): the question, its group, "read by a
model in N of M runs", "Not counted in calls", Hypothesis, and its sessions. They are outside the
Pareto sentence and the list's counts, and are archived and put back as any stored issue. The judge
does not read them yet: its input (`SessionIssueInput`) holds a rule's kind only.

**The Project Agent investigates (`sessionIssueAgent`, RC-2080).** Where the flag and `agents` are
on and the agent has a model, the job opens Project Agent investigations in place of the judge's one
call (`investigate.ts`); otherwise the judge runs as before. At most 5 a run, unchanged facts
skipped, the weak cases first: rows to look at and rows withheld for no cause, then Agent health
issues (`trace_signals`) with no fix, then session issues with a cause and no fix, then the rest.
Each run checks the agent's usage limit and reserves its budget under the organization's daily
budget (`session_issue_judge_calls`, purpose `investigate`); a refusal stops the run's new
investigations. The agents layer fills `investigationSeams` (`agents/routines/system/investigate.ts`)
and opens one thread per issue (`session_issue_investigations`); its first message holds the facts,
never message text. The agent ends with `record_issue_finding` (`agent-finding.ts`): only the Project
Agent, in an open investigation thread, once (the call claims the investigation before it stores, so
two calls at once store one finding). The answer goes through `checkAnswer` (a citation
outside the issue is dropped; none left is `unclear`), and is stored with `source = 'agent'`, its
thread, the agent's group and the fixed map's group. An Agent health finding is keyed
`agent_health` / `<kind>:<subject>` with its `signal_id`, and its cause check asks the sessions the
signal names against others (`CheckIssue.issueSessionIds`). A run that ends without a valid call
stores `unclear` with its thread. A group that differs from the fixed map is a disagreement
(`listGroupDisagreements`) and never moves the row.

**The agent finds new issues (`sessionIssueAgent`, RC-2081, projects that allow content).** After
the investigations, the job opens one sweep thread (`find.ts`, `session_issue_sweeps`) naming up to
20 runs, the failed and unanswered first (`listReadRuns`). The agent calls `propose_session_issue` at
most 5 times (`session_issue_proposals`; the cap holds for calls at once): a proposal whose example sessions are not the project's
runs is `dropped`, and a question proposed in the last 7 days is refused. A kept proposal queues a
checks-only run (it runs only while `sessionIssueAgent` is still on), which asks its question over the runs the reads use (`loadReadRuns`), the runs
shared out so the asks stay under `READ_MAX_ASKS`, with one reservation under the daily budget. True
in at least 5 sessions and 5% of the runs answered (`readPasses`), it is stored as an open
`agent_found` issue (subject the proposal's id, to look at), which the next run investigates first;
below either bound it is `rejected`. An `agent_found` cause is checked on the sessions its question
was true of. The four fixed questions keep running beside it.

**The agent's answers survive a live run (RC-2085, `sessionIssueAgent`).** An issue's sessions and
events come from `issue-events.ts`, for every evidence shape an Agent health signal stores: turns
with their offending step, turns alone (`sequence_chain`, `workflow_*`: every step of the turn), steps
alone, or none. The first message names them (`session <id>: <event ids>`) and says the run's budget
is small, so the run does not spend it finding them. A citation by the span id the read tools show
counts as its event when that event is the issue's, in the cited session (`citeByEvent`); anything
else is still dropped. An investigation or sweep thread's tool results carry a note to record now
once the run's next calls may reach its budget (`withInvestigationBudget`,
`agents/routines/system/investigate.ts`); the runtime and the budget are unchanged. A sweep's end,
however its run ended (an answer, its budget, the usage limit), queues the count over the runs of
the proposals it left pending. A sweep or investigation still open after `STUCK_AFTER_MS` (6 hours:
its run never told its end) is closed by the next run, a sweep `done` and an investigation `unclear`
with no finding, so that run can open them again; their reservations keep their worst case. Partial unique indexes
keep one open sweep a project and one open investigation an issue (`session_issue_sweeps_open_idx`,
`session_issue_investigations_open_idx`): a second run at once opens nothing and gives back its
reservation.

RC-2082 shows the agent's work, behind `sessionIssueAgent` (`agentWork` on the page and
`get_session_issues`; nothing is read with it off, and the judge's own read stays judge-only). A
finding whose cause passed its check shows in the Panel as the judge's does, marked "Found by
Ratel's agent, checked on your traces" with "See the investigation" opening its thread; the mark
and the link count in the Panel's 60 words. An `agent_found` issue is listed under "Found by
Ratel's agent" (`readAgentFoundRows`, `FoundIssues`) with "in N of M runs", not counted in calls,
a Hypothesis with no cause or fix until its investigation passes; it archives like any stored issue.
A passed agent fix is on Fixes as kind `agent_fix` (`readAgentFixes`), with its counts, its cause,
its check and the investigation link. It is the stored issue's session fix (`session:<row id>`), so
it archives and comes back through `fix_archived_at`, and a rule's own fix for the same issue comes
first. Agent health issues (signals) get no agent fix on Fixes yet.
