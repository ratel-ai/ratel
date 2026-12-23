# 33. Task completion reads silent failures with the rules of the issues they match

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
   share it later.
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
