# Task economics

Traffic, successful tasks, the success rate and the cost per successful task for one
window, in total, by UTC day and by intent. Agent health, the Overview and the MCP operation
`get_task_economics` all read `loadTaskEconomics`, so their numbers never disagree. The
definitions are in [ADR 0034](../../../../../../docs/adr/0034-task-economics.md).

- `model.ts` holds the definitions as pure functions: `taskEconomics` (the numbers of a set of
  task groups), `economicsChange` (the previous window, only when both windows are big enough)
  and `taskEconomicsReport` (totals, days, intents and notes).
- `load.ts` is the loader. It reads `trace_task_outcomes` only, and it reads no text.

## What it reads

- A task belongs to the window it ended in: `[now - windowDays, now)`, as on task completion.
- Totals and days are summed in SQL, by UTC day and stored result. The totals are the sum of
  the days, so the two always agree.
- The cost is the one the outcome reading stored on each task (`cost_usd`, `priced`). A task
  is priced only when every model call linked to it has a price. A stored cost follows a price
  change only when the task is read again.
- Intents are the intent of each task's first turn (the task id), through
  `loadTurnIntents`. A task with no intent goes in the `No intent` row. The split reads at most
  `MAX_PAGE_TASKS` (20,000) tasks, newest first; with more, `capped` is true and a note says
  the intents cover the newest tasks only. Without a cap, the intents add up to the totals.
- The previous window has the same length and ends where this one starts. The change is given
  only when both windows have at least `traceOutcomes.minSessions` tasks.
- The report's `notes` say what was left out: tasks with no result, unpriced tasks, a capped
  intent split, and a missing comparison.

The numbers sit behind the `sentimentAnalysis` switch, as task completion does. They call no
model and do not change the health score.
