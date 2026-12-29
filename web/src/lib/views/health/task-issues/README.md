# Task issues

The one connection between tasks and issues: which issue failed or slowed down each task. Agent
health's Issues list, an issue's side panel, the links from Root cause analysis
and `fixFirst` in MCP all read it, so their numbers never disagree. The decision
is in [ADR 0037](../../../../../../docs/adr/0037-tasks-and-issues-share-one-connection.md).

It is on where both `sessionIssues` and `sentimentAnalysis` are on. It calls no model, stores
nothing, and does not change the health score.

| File | Holds |
|---|---|
| `model.ts` | `matchTaskIssues` (each task's main issue and the ones also seen in it) `provenByTasks` (the errors the list left out that hurt tasks in enough sessions) and `countTaskIssues` (each issue's tasks and shares, and the tasks with no issue). Pure |
| `cause-issues.ts` | the issue each silent cause shares its rule with; null for a cause that has none |
| `load.ts` | `loadTaskIssues`: the window's tasks matched to a list the caller already read with `whereabouts` |
| `read.ts` | `readTaskIssues`: the same for a caller with no list (MCP), and `issueListOptions`, the options Agent health reads its list with |
| `gain.ts` | `issueGain`: what fixing a set of issues gains at most, `issueFriction`: the share of tasks completed after friction it takes away, which the fix shows on Fixes (`views/fixes/friction.ts`), and `measuredTasks`: what a shipped fix changed. The definitions are `fixEstimate` in `task-economics/model.ts` |
| `fix-first.ts` | `fixFirst`: the fewest issues behind 80% of the failed tasks, and the message about them |
| `place.ts` | `issueHomes` (the listed row that already tells an issue) and `placeTaskIssues` (the other issues, in the group they belong to) |
| `examples.ts` | the newest tasks of each issue, for its panel |
| `view.ts`, `root-cause-issues.ts` | the rows of the list, and the issues each root cause opens |
| `reason-issues.ts` | `reasonIssues`: the listed issues behind each reason, for Root cause analysis on Agent health |

## Which issue a task has

An issue belongs to a task when it happened in the task's session between its start and its end. A
failed or slowed-down task has at most one main issue:

1. A task that ended on a failed call, or in which a call failed and a later one worked: the issue
   of the last failed call. Where no listed issue tells it, an error the list left out as unclear or
   too small stands in, when it hurt tasks in at least 5 sessions.
2. A task that failed silently: the issue of the same rule (`cause-issues.ts`).

A task with the wrong work, a claim with no action, a person who went away or a correction by the
person has no main issue. "I can't" fails no task, so a missing ability is never one. A task with none says why (`NoIssueReason`): its error was in too few
sessions, its error is not listed, or no call failed. The main issue always has a panel, so no link is dead. The
other issues that happened in the task are "also seen", and count in no share and no estimate.

`missing-abilities/` groups the refused tasks (`unknown`, `could_not_do` in doubt) by what the agent said it cannot do. Its rows,
the row for the other things and the tasks under the 5-session minimum add up to all of them.

## Where an issue stands

There is one Issues list, never a second one for tasks. An issue that a listed row already tells
shows its tasks in that row's panel: their tasks are read together, so nothing counts twice. Any other issue
that hurt a task is a row of its own in the group it belongs to ("Errors", "Tool related") when it has an
open fix, the gate of every session issue there. A missing ability with an open fix is a
row too, with its sessions and no failed task. An issue without a fix has no row: Root cause analysis names it
and opens its panel. The
list shows at once and takes the tasks in when they are matched; the rows already there keep their
place.

The console draws the share as a bar (`components/console/health/focused/TaskVisuals.tsx`), in the side
panels only: the table keeps its columns. In an issue's panel the
share is added over what it already shows and replaces none of it; its own traces stay the one list to look at. MCP gives the same numbers as text.

Root cause analysis in Details of tasks lists no root causes of its own. Each reason opens on the issues
that explain it (`components/console/sentiment/ReasonIssueBars.tsx`), with the names and the panels of the
Issues list, then on its tasks with "No shared issue found", which open with why; the two add up to the reason's tasks. Where the issues can't be
read, the reason's root causes stand in for them. An issue opens its panel, and its row in the
Issues list comes into view and blinks (`components/console/health/focused/use-pointed-row.ts`); an issue in
no row only opens.

## The fix of a missing ability

`views/fixes/ability-fixes.ts` makes one fix for each named ability: "Build a tool to …". It is listed on
Fixes with the other fixes, and in `list_fixes` for a caller that may read captured text. The issue shows
only the Fix button that opens it.

It says how many requests the agent refused, and nothing about task completion or cost: a refusal can be
the right answer. It is under "Not tested yet" until a simulation on past runs proves it. The test counts
refused requests and good runs apart (`newToolTally`), and it proves the tool only when requests are done,
the verdict is "better", and good runs were tried and none broke (`provenTest`). An ability that another tool may cover has no
fix (`fix-drafts/store.ts#coveredAbilities`), until the agent's tools change or 5 more sessions are refused. The instructions hold the drafted
definition as JSON and what the test measured, and tell the coding agent to find the real system first,
to ask when there is none, and to have the person confirm a booking or a payment.

## Reading the numbers

- The failed shares of all issues and of the tasks with no issue add up to 100%. So do the
  slowed-down shares.
- An estimate is a ceiling. Every issue that hurt a task has one, however few its tasks: completion
  that does not move reads "No change". Several issues are read over all their tasks together,
  never by adding gains.
- The cost per successful task can go up, and then the text says so.
- `partial` is true when the events, the tasks or the replies were cut at a limit.
- A missing ability's name comes from a reply, and an error's message is captured text: neither is
  shown to a reader who may not read content (`mayRead`).
