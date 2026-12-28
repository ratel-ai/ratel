# 37. Tasks and issues share one connection, and the gain of a fix is a ceiling

## Status

Accepted 2026-12-23. `web/src/lib/views/health/task-issues/`. It builds on
[0038](0038-task-economics.md) and [0036](0036-silent-causes-share-the-issue-rules.md).

## Context

Root cause analysis says why tasks failed. The issue list says what goes wrong in sessions. They
read the same traces but did not know of each other: a person could not go from a cause to the
issue to fix, and an issue did not say how many tasks it hurt or what a fix would win. One failed
task can hold several issues. If each issue counted it, the shares would add up to more than 100%,
and the gains of two fixes would count one task twice.

## Decision

1. **A failed or slowed-down task has at most one main issue.** It is the issue of the last failed
   call, or the issue that shares the rule of the silent cause. Any other issue
   that happened in the task is "also seen", never the reason. The shares of all issues and of the
   tasks with no issue add up to 100%.
2. **Root cause analysis names every shared problem; the Issues list holds what can be fixed.** An
   issue behind tasks gets a row by the gate of every other session issue: at least 5 sessions and an
   open fix on Fixes. One without a fix is named by Root cause analysis, and a click opens its
   panel. A task whose issue is under the minimum, or is archived, counts as a task with no issue.
   No link is dead.
   The list leaves out an error whose text names no reason, or that is too small for a row. When
   such an error failed or slowed down tasks in at least 5 sessions, the tasks prove that it
   matters. Then it is told by the issue of Agent health about the same failure (a loop on it, or
   unchanged retries in at least half of the turns where the tool failed), and by an issue of its
   own only where there is none. A listed issue always keeps its tasks. An error with no reason has
   no suggested fix. MCP returns these errors as `errorsBehindTasks` in `get_session_issues`.
3. **Some causes have no issue.** `claimed_without_action` (a hallucination), `abandoned` and
   `wrong_action` have no link.
4. **A missing ability is an issue** of the requests the agent refused (`could_not_do` in doubt), one
   for each ability, with the same 5-session minimum. It is no task's main issue and is in no share or
   estimate, because a refusal fails no task: "I can't" can be the right answer. It is not a row of `trace_signals`.
   Its fix is "Build a tool to …" on Fixes ("Need you"), over the last 30 days, and the issue only
   links to it. Like every fix, it is "Not tested yet" until a simulation measured it. One model call
   drafts the tool's definition, or names the tool that already does the request; then there is no
   fix until the agent's tools change or 5 more sessions are refused. The eval gate replays up to 10 refused asks and 5 completed tasks, with and without the
   tool: a model plays the person, and lookups get the project's own recorded results. The
   test proves that the agent finds the tool and finishes the ask. It
   does not prove the customer's own system behind the tool; the count after shipping does. The test counts refused requests and good runs apart: one broken good run,
   or a verdict other than "better", and the fix stays "Not tested yet". The fix says how many requests were
   refused, and claims no gain. When it is marked shipped, its refused requests in the 30 days
   before and since are compared for 60 days. There is no verdict before 7 days and enough tasks.
   It can be archived. Only its shipment and its archive mark are stored, under a hash.
   "Other things the agent cannot do" names no tool to build, so it has no fix.
5. **The gain of a fix is a ceiling, and always says "up to".** Every failed task of the issue
   becomes completed. Each fixed or slowed-down task then costs the average of the priced tasks that
   completed without friction. The definitions of ADR 0038 do the rest. Several issues are read over
   the union of their tasks. The cost can go up, and is then shown as going up. Every issue that
   hurt a task has an estimate, however few its tasks: it counts only the tasks seen. After a fix
   ships, the measured change replaces the estimate.
6. **What to fix first is for agents only.** `get_task_economics` returns `fixFirst`: the fewest
   issues that cover at least 80% of the failed tasks, five at most. When they cover less, it says
   the share they do cover. Details of tasks does not show it.
7. **Computed when read.** The matching uses the list that the page already read
   (`AnalyzeOptions.whereabouts`), so it reads no event twice and stores nothing. MCP builds its
   answers from the same report as the console.
8. **One list.** The issues behind failed tasks that have a fix stand in the groups of the one Issues list. An issue
   that a listed row already tells adds its tasks to that row, over the union of their tasks. The
   list never waits for the tasks. Shares and estimates are drawn, not told in sentences.
9. **No new switch.** It needs `sessionIssues` and `sentimentAnalysis`. No model call. The health
   score does not change.

## Consequences

- A fix of an issue that is only "also seen" can help tasks, and we do not count that.
- A task can be under two root causes when two tools failed in it. Each cause then names only the
  issues about its own tool.
- Two errors of one tool are two issues, so `fixFirst` can name one tool twice.
- `get_root_causes` and `get_task_economics` read the issue list too when both switches are on, so
  they take longer than before.
