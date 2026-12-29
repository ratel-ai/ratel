# 36. Task completion reads silent failures with the rules of the issues they match

## Status

Accepted 2026-12-17. Outcome rule version 4 and task rule version 5 of the outcome reading
(`web/src/lib/readings/trace-signals/outcomes/endings/`).

## Context

Task completion called a turn completed when one of its calls worked. But a run can fail
silently: its spans end OK, and the person still gets no whole answer, or the work does not happen.
Rule version 3 read two such cases: `no_answer` and `answer_cut`. The code had seven more
scenarios, and Agent health or Hallucination detection already named most of them as issues:

- an error hidden in an OK tool result
- a run stopped with a tool call pending
- a reply that claims an action no call made
- a loop ended by a step cap
- a run cut at a time limit
- an empty final answer
- a clarifying question the person never answered

A second copy of a rule in task completion would drift from the issue's rule. Then Agent health
would name a run as a hidden error while task completion called the same run completed, or the
reverse. The two pages would disagree about one trace.

## Decision

1. **One rule per scenario, shared.** Each silent cause calls the same pure function as the issue
   or hallucination kind it matches. These functions live in the lowest module that both readers
   can import (`signals/cut-off.ts`, `signals/hidden-error.ts`, `signals/loops.ts`,
   `trace-problems/detect-run.ts`, `hallucinations/claims.ts`). A scenario with no issue yet
   (`tool_pending`, `empty_answer`, `abandoned`) keeps its rule in the same place, so an issue can
   share it later. (Since 2026-12-23 `tool_pending` and `empty_answer` have their issue.)
2. **One reader per cause, one pass.** A reader in `outcomes/endings/` reads one cause and knows
   nothing of the others. `readEndings` runs all readers over the window. When two readers find a
   cause in one turn, the first in `ENDING_READERS` wins. The specific causes come first: a run that
   a time limit, a step cap or a pending tool call stopped is named for that, not as the plain
   `no_answer` it also is.
3. **A cause fails the turn and the task.** A turn with a cause fails with that cause, whatever its
   calls did. Its task is `not_completed` with the cause as its `reason`. A reply cannot overrule
   the trace: a reply that says "done" over such a run is a false completion.
4. **A reader reads only what the window holds.** When a reader cannot read the window (for
   example, it needs replies and the project captures no content), it is not run. The run summary
   lists its cause as unread (`endingsUnread`), so a zero is never read as "none".
5. **Behind `sessionIssues`.** The silent causes are read only where the organization has
   `sessionIssues` on, the same switch as the session issues they share their rules with.
6. **The version bump re-reads old rows.** Raising `OUTCOME_RULE_VERSION` to 4 and
   `TASK_RULE_VERSION` to 5 makes the next reading rewrite its window and drop older rows elsewhere.
   No page shows a completion that the old rules decided.

## Consequences

- Agent health and task completion name the same runs for each shared scenario. On the
  trace-problems bench, `completion-agreement.test.ts` holds this for `hidden_error`, `looped_out`
  and `time_limit_cut`. `completion-measure.test.ts` holds that no clean control session turns
  not-completed (15,618 sessions).
- On the bench, the completion rate goes from 95.15 % to 94.01 %: 369 of 32,484 tasks change
  (`hidden_error` 75, `looped_out` 258, `empty_answer` 36). On the Site Copilot demo nothing
  changes: the seed plants no silent failures. Its 2 `claimed_without_action` turns are true and
  were already failed by a failed call.
- A change to an issue's rule also changes task completion. This is the point, but it means such
  a change must raise the outcome rule version too.
- `looped_out` needs proof that no answer came: the run's own model calls. A turn with no trace id,
  or a run with no model call, stays completed, and its loop shows as an Agent health issue only.
  We accept these missed failures, because a good task must not be marked failed. A trace whose
  final model span is dropped or arrives late still looks unanswered. Watch it on the first
  customer projects.
- What a project must send for each cause is listed in the
  [trace-signals README](../../web/src/lib/readings/trace-signals/README.md). A project that sends
  no tool calls, no finish reasons or no content gets fewer causes, and the summary says which
  ones were not read.

## Changes on 2026-12-23: a bar for rules that fail a task

Outcome rule version 5 and task rule version 7.

1. **19 in 20.** A rule may make a task `not_completed` only when at least 19 of every 20 tasks it
   fails really failed, on labelled cases (`outcomes/bench/`). A rule under the bar may give
   `unknown`. We report the good tasks each rule wrongly fails. We accept missed failures.
2. **`could_not_do`.** A reply that only says the agent cannot do it fails its task. The reply must
   open with that and give nothing else, it must be about an act ("I can't book rentals") or a
   missing tool or right, only lookups may have worked in the turn, and the ask must be known.
   A reply that something was not found, seen or reached never fails a task: it is also the right
   answer to a search, or to an ask for what is missing. A task that ends on one is `unknown`. On a
   blind batch the first run failed 36 tasks, all of them rightly: it caught 36 of 80 plain refusals
   and failed 0 of 80 good answers worded as a negative. It misses more than half of the refusals.
   More phrases do not close that gap; a question to a model could.
3. **Follow-ups stay in their task**, a "not found" for a record a tool just gave is a `tool_fault`,
   and an apology for a failed call does not blame the turn before it.
4. **A session that ends on searches alone is `unknown`.** No labelled case tells whether the agent
   found its answer or gave up.

On the Site Copilot demo, the shown success rate goes from 93.0 % to 89.6 %, and the true rate of the
same tasks is 88.6 %. Good tasks marked failed go from 2 to 0. 18 failed tasks end on missing data
and show as `unknown`. The 14 failed tasks still shown as
completed are wrong answers that no rule reads. The trace-problems bench does not change: it sends
no replies and no messages.

## Changes on 2026-12-25: a missing sign is not a failure

Outcome rule version 6 and task rule version 8. Some agents write one record per model when the run
closes, some send no output count, and some stop a run on purpose when a newer message comes. The
rules read these as failures. Three general rules, shared by the issues and task completion:

1. **A call is placed by its end** (`answeredAtEnd`). An answer at the close of the run clears
   `looped_out`, `no_answer` and `time_limit_cut`, whichever record holds it.
2. **No sign is `unknown`** (`endingUnreported`). A last call with no output count and no finish
   reason does not show how the run ended.
3. **A run that the session goes on from within 30 seconds** (`continuedRuns`) is `unknown`, not
   `tool_pending`: the next run says how the task went.

We accept the cost: a run that dies without a last record is `unknown`, not failed. A tool that
waits for the person and reports only after the answer can still look like `tool_pending`, because
the trace does not name the tool that never reported.

## Changes on 2026-12-28: more rules give `unknown`

On two weeks of real traffic, three rules failed 45 tasks. We read each reply, and none had clearly
failed. All three were under the bar, so they now give `unknown`. The versions stay 6 and 8, because
no release has them yet.

1. **`claimed_without_action` fails no task.** Words alone do not prove a false claim: "the change is
   merged" reports on something else, and "added" can be the work of a tool named `update`. When a
   rule for false claims passes the bar, it can fail a task again.
2. **`hidden_error` fails no task.** All the hits were lookups and shell commands that printed an
   error, or results over a size limit. A lookup that the agent went on from is not read at all. The
   task is `unknown` when a call that changes something, or the run's last call, holds the error.
   The Agent health issue does not change: it still lists every hidden error.
3. **`abandoned` needs a turn that only asked.** When a call that may change something worked, or an
   answer of more than 240 characters came before the question, the task is `unknown`. "I found two
   accounts. Which one?" still fails.

4. **A failed call among calls that worked does not fail a task that has an answer.** On labelled real
   traffic, 1 of 26 such tasks had failed. The call is mostly a side step after the work was done, such
   as a summary email that was refused. The task still fails when no call worked, or when no answer was
   captured. This rule does not depend on `sessionIssues`.

5. **A guess from the agent's next reply fails no task.** "You're right" or "I was wrong" in the next
   reply suggests that the person objected. On labelled real traffic it was a real admission in 19 of
   26 cases, but only 13 of those tasks had failed. The task is `unknown`, unless the person's own
   words or the model decide it. The rules that read "the person asked for a human" and "the person
   asked again" from a reply are removed: they were wrong in all 7 cases, because agents hand work to
   other agents and retry on their own.

We accept the cost: a real false claim, or a change that failed silently, is `unknown`, not failed.

A review of the rules found good runs that they still failed. So, on the same day:

6. **`could_not_do` fails no task** (replaces point 2 of 2026-12-23). "I can't" is right where no tool
   does it, and wrong where one does. Until the agent's tool list is checked, the task is `unknown`. A
   business rule, a condition or a missing detail ("I can't cancel orders that have already shipped")
   names no missing tool.
7. **`abandoned` needs a turn with no call that worked and a reply that only asks** (replaces point 3).
   An answer before the question, however short, or an offer of a next step gives `unknown`.
8. **`empty_answer` needs 0 output tokens, or all of them reasoning.** More reasoning than output means
   that the two are counted apart, and says nothing. A captured reply gives `unknown`.
9. **`tool_pending` needs a tool that the window shows running.** An app can run a tool itself, outside
   the trace, and such a run ends well.
10. **A doubt is stored** (`trace_turn_outcomes.doubt`). Before, a later reading of the same session lost
    it and called the task completed.

A second review found four more:

11. **`answer_cut` needs a run with no whole answer before the limit.** A helper call after the answer (a
    chat title, an output check) often stops at a small limit. Beside the answer it is not read at all;
    later in the run it gives `unknown`.
12. **`empty_answer` needs a run that counts its output.** Where every call says 0 output tokens, the
    export may write 0 for no usage, so the task is `unknown`.
13. **`tool_pending` gives `unknown` when a later run of the session runs the tool,** however much later.
    The first run may have waited for the person's approval. A refused approval is still a limit: the
    tool never runs, and the task fails.
14. **`looped_out` needs a loop of lookups, or a run that was still asking.** An agent can speak through a
    tool (`post_message`), and its run ends well on that call. Where the run closed on a loop with a
    tool that does more than look things up, the task is `unknown`.
