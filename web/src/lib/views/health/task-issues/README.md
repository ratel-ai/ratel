# Task issues

The one connection between tasks and issues: which issue failed or slowed down each task. Agent
health's "Issues behind failed tasks", an issue's side panel, the links from Root cause analysis,
the message in Details of tasks and MCP all read it, so their numbers never disagree. The decision
is in [ADR 0036](../../../../../../docs/adr/0036-tasks-and-issues-share-one-connection.md).

It is on where both `sessionIssues` and `sentimentAnalysis` are on. It calls no model, stores
nothing, and does not change the health score.

| File | Holds |
|---|---|
| `model.ts` | `matchTaskIssues` (each task's main issue and the ones also seen in it) and `countTaskIssues` (each issue's tasks and shares, and the tasks with no issue). Pure |
| `cause-issues.ts` | the issue each silent cause shares its rule with; null for a cause that has none |
| `load.ts` | `loadTaskIssues`: the window's tasks matched to a list the caller already read with `whereabouts` |
| `read.ts` | `readTaskIssues`: the same for a caller with no list (MCP), and `issueListOptions`, the options Agent health reads its list with |
| `gain.ts` | `issueGain`: what fixing a set of issues gains at most, and `measuredTasks`: what a shipped fix changed. The definitions are `fixEstimate` in `task-economics/model.ts` |
| `fix-first.ts` | `fixFirst`: the fewest issues behind 80% of the failed tasks, and the message about them |
| `examples.ts` | the newest tasks of each issue, for its panel |
| `view.ts`, `root-cause-issues.ts` | the rows of the list, and the issues each root cause opens |

## Which issue a task has

An issue belongs to a task when it happened in the task's session between its start and its end. A
failed or slowed-down task has at most one main issue:

1. A task that ended on a failed call, or in which a call failed and a later one worked: the issue
   of the last failed call.
2. A task that failed silently: the issue of the same rule (`cause-issues.ts`).
3. A task the agent could not do: the ability it is missing (`views/health/missing-abilities/`).

A task with the wrong work, a claim with no action, a person who went away or a correction by the
person has no main issue. The main issue is always one the list shows, so no link is dead. The
other issues that happened in the task are "also seen", and count in no share and no estimate.

`missing-abilities/` groups the `could_not_do` tasks by what the agent said it cannot do. Its rows,
the row for the other things and the tasks under the 5-session minimum add up to all of them.

## Reading the numbers

- The failed shares of all issues and of the tasks with no issue add up to 100%. So do the
  slowed-down shares.
- An estimate always says "up to". It is not given for the completion when the issues failed fewer
  than 5 tasks. Several issues are read over all their tasks together, never by adding gains.
- The cost per successful task can go up, and then the text says so.
- `partial` is true when the events, the tasks or the replies were cut at a limit.
- A missing ability's name comes from a reply, and an error's message is captured text: neither is
  shown to a reader who may not read content (`mayRead`).
