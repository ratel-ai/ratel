# 38. Task economics: successful tasks and the cost per successful task

## Status

Accepted 2026-12-17. `web/src/lib/views/health/task-economics/`.

## Context

Task completion says which tasks worked. A business owner also needs numbers to optimize:
how much traffic the agent had, how many tasks succeeded, and what one success cost. Agent
health, the Overview and MCP must show the same numbers, so each definition must live in one
place. The outcome reading stores each task's cost on `trace_task_outcomes` (`cost_usd`,
`tokens`, `priced`), so the pages sum stored rows and never price tasks on load.

## Decision

1. **Traffic** is the tasks that ended in the window and have a result: `completed`,
   `completed_after_friction` or `not_completed`. `unknown` tasks are left out of every number
   and counted in a note.
2. **A successful task** is `completed` or `completed_after_friction`. Friction counts as a
   success and keeps its own line.
3. **Success rate** is successful tasks ÷ traffic. With no traffic there is no rate.
4. **Cost per successful task** is the spend of all priced tasks, failed ones included, ÷ the
   successful priced tasks. A task is priced when every model call linked to it has a price.
   Unpriced tasks are left out of both sides, and the coverage (priced tasks ÷ traffic) shows
   beside the number. With no priced task or no priced success there is no number: null, never
   $0.
5. **Windows.** A task belongs to the window it ended in, `[now - days, now)`. Days are UTC.
   The change is against the previous window of the same length, and only when both windows
   have at least `traceOutcomes.minSessions` tasks. Counts and the cost change as a share of
   the previous value; the success rate changes in points.
6. **Intents.** A task's intent is the intent of its first turn. Tasks with none go in a
   `No intent` row. The split reads at most 20,000 tasks, newest first, and says when it is
   capped. Without the cap, the days and the intents each add up to the totals.
7. **Averages by status.** Beside each status: tool calls a task, over all its tasks, and cost a
   task, over its priced ones. With no tool call in the window, or no priced task, there is no
   number.
8. **One function, one loader.** The pure `taskEconomics()` holds the definitions, and
   `loadTaskEconomics()` is the only reader. Every surface reads the loader.
9. **Switch.** The numbers sit behind the `sentimentAnalysis` switch. No new flag, no model
   call, and the health score does not change.

## Consequences

- Failed tasks raise the cost per successful task, so the number moves when the agent wastes
  spend, not only when prices change.
- A project whose model calls have no price shows traffic and the success rate, but no cost.
  The coverage tells the reader how much of the traffic the cost stands on.
- A stored cost follows a price change only when the outcome reading reads the task again.
