# Task economics

Traffic, successful tasks, the success rate and the cost per successful task for one
window, in total, by UTC day and by intent. Agent health, the Overview and the MCP operation
`get_task_economics` all read `loadTaskEconomics`, so their numbers never disagree. The
definitions are in [ADR 0038](../../../../../../docs/adr/0038-task-economics.md).

- `model.ts` holds the definitions as pure functions: `taskEconomics` (the numbers of a set of
  task groups), `economicsChange` (the previous window, only when both windows are big enough)
  and `taskEconomicsReport` (totals, days, intents and notes).
- `fixEstimate` (`model.ts`) gives the same numbers after a fix: the fixed tasks complete, and each
  costs the average of the priced tasks completed without friction.
  [`task-issues/`](../task-issues/README.md) uses it for one issue and for several.
- `load.ts` is the loader. It reads `trace_task_outcomes`, and counts the window's sessions in
  ClickHouse `trace_events`. It reads no text.

## What it reads

- A task belongs to the window it ended in: `[now - windowDays, now)`, as on task completion.
- Totals and days are summed in SQL, by UTC day and stored result. The totals are the sum of
  the days, so the two always agree.
- The cost is the one the outcome reading stored on each task (`cost_usd`, `priced`). A task
  is priced only when every model call linked to it has a price. A stored cost follows a price
  change only when the task is read again.
- `averages` is what a task of each status took: its tool calls (`invoke` steps of its turns in
  `trace_turn_steps`) over all its tasks, and its cost over the priced ones. An agent that sends no
  tool call, or a status with no priced task, has no number, never 0.
- Intents are the intent of each task's first turn (the task id), through
  `loadTurnIntents`. A task with no intent goes in the `No intent` row. The split reads at most
  `MAX_PAGE_TASKS` (20,000) tasks, newest first; with more, `capped` is true and a note says
  the intents cover the newest tasks only. Without a cap, the intents add up to the totals.
- The previous window has the same length and ends where this one starts. The change is given
  only when both windows have at least `traceOutcomes.minSessions` tasks.
- The report's `notes` say what was left out: tasks with no result, unpriced tasks, a capped
  intent split, sessions with no task result, answers no model checked, and a missing comparison.
- `sessions` is how many of the window's sessions have a task with a result. The success rate says
  nothing about the others: an `unknown` task, or a session that made no turn. Null when ClickHouse
  could not count them. `modelChecked` is how many tasks a model answered about: 0 means that rules
  alone read them, so a wrong answer that looks right counts as successful.

The numbers sit behind the `sentimentAnalysis` switch, as task completion does. They call no
model and do not change the health score.

## Where Agent health shows them

Agent health's task card keeps only the status rows and the hallucination rate. Its link "See
more details" opens Task details (`components/console/health/focused/TaskDetails.tsx`), a
panel over the page kept in the address (`rc=1`), so a reload opens it again. Top to bottom:
the four numbers (`panelStats`: success rate, total tasks, average daily tasks from the first day
with a task (`averageDailyTasks`), cost per successful task), what to fix first (`task-issues/fix-first.ts`, in its own Suspense,
so the numbers never wait for it), the status
rows with average tool calls and cost (the page's own card has neither), the daily charts over the last N days (`economicsDays`), the intents in a short box that scrolls on its own, then Root cause
analysis. A status row or an intent narrows Root cause analysis at the panel's bottom. The page
reads task economics only while the panel is open. A click on the page outside the panel, or
Escape, closes it.
