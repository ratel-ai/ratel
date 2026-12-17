# 30. Prompts keep their versions; Ratel proposes prompt edits that a person publishes

## Status

Accepted. Changes [0019](0019-prompts-and-models-in-the-catalog.md)'s "one version per item and no
history". The proposed edits ship behind the `fixRequests` switch (RTL-2303); the version history
is on for every project.

## Context

ADR-0019 keeps one row per prompt: `version` is a counter that every write bumps, and the old text
is gone. To improve a prompt from the runs that failed with it, Ratel must know which text those
runs used, show a reviewer the exact change from that text, and let a person undo a publish. The
traces do not record which prompt version ran: the SDK knows it (`version`, `source` platform or
fallback) but does not send it yet.

## Decision

- **A history table, `prompt_versions`.** Each write of a prompt (create, edit, publish, archive,
  restore) keeps one row with the counter after the write, the text, the name, the description and
  the status, in the same transaction as the write. Migration 0157 backfills the current row of each
  prompt (`source = backfill`). The live `prompts` row stays the one the SDK reads; nothing in the
  pull changes.
- **A candidate is a history row with no version.** `source = proposal`, `version` null, and the
  `base_version` it was made from. It is never served. Publishing it is one explicit act,
  **Approve & publish**: the approval of its fix's request once its sandbox test passed
  (`decide_fix_request` with `publish: true`, the card's or the panel's "Approve & publish"). In
  the decision's transaction, the live row gets its text and the next counter, only while the live
  version is still its base and the candidate's text is the tested text (`stale` otherwise), the
  candidate's row becomes that version and the shipment is recorded. A refusal or an error changes
  nothing and leaves the request open; a retry answers the same version. A plain approval does not
  publish, and `publish_prompt` refuses a `candidateId`.
- **Restore is a publish of an older version** (`publish_prompt` with `version`): the live row gets
  that version's text as a new version. A restore never rewrites history.
- **Proposed edits (`prompt_edit_proposals`, `views/prompt-edits/`).** The job
  `propose_prompt_edits` reads the failed runs of the last 7 days (ClickHouse), finds the prompt
  each one ran with, groups them by the exact prompt version and the failure pattern, and drafts one
  minimal edit per group (at least 3 runs, on the live version) through the model kit
  (`prompt_edit_draft`, at most $0.05 of the daily budget). Without a configured model nothing is
  drafted. Each proposal is the fix `prompt:<id>` (kind `prompt-edit`), with its evidence and its
  exact versions.
- **The active prompt of a run** (`views/prompt-edits/domain/active.ts`). The version is resolved
  in this order, and the proposal records the source that gave it (`version_source`, the weakest
  source of its runs):
  1. `sdk`: the SDK emits one short child span `ratel.prompt.read` per prompt read
     ([ratel-sdk #101](https://github.com/ratel-ai/ratel-sdk/pull/101)), with `ratel.prompt.name`,
     `ratel.prompt.version` (absent for a fallback read) and `ratel.prompt.source` (`platform` or
     `fallback`). It never writes them on the host span. A run that reads several prompts has several
     read spans: the three attributes are read together per span, and each prompt of the run is
     resolved on its own (the run counts in the group of each). A read with `source = fallback` ran
     the code's fallback: it gives no active prompt.
  2. `text_match`: ingest found a stored version's text in the run's system text (below).
  3. `live_at_time`: else the version live at the run's time, of the Catalog prompt named as the
     run's agent, the one prompt of the run's code agent, or the one prompt live in the project.
  The panel, the fix's evidence and `get_fix` say which: "verified by the SDK", "matched by prompt
  text" or "inferred from the live version at run time".
- **The prompt text match is done at ingest, and only its result is stored**
  (`lib/ingest/prompt-match`). Ingest strips prompt text from the stored spans, and the raw bodies
  are pruned and read only with `read_content`, so the text cannot be read later. When a model call
  carries system instructions or system messages and no `ratel.prompt.name`, ingest compares that
  text with the project's stored prompt texts: each version that went live and each candidate, under
  the prompt's name now. Each run of whitespace reads as one space, and a `{{name}}` variable reads
  as any text (also none). A version matches when its text is inside the system text; the longest
  match wins, a published version wins a tie with a candidate, then the most recent version of one
  prompt, and the same longest text in two prompts is no match. The span keeps `ratel.prompt.inferred_name`, `ratel.prompt.inferred_version` (or
  `ratel.prompt.inferred_candidate` for a candidate, which is never an active prompt) and
  `ratel.prompt.match = text`; never the text. So the match does not depend on `read_content`. The
  cost has a bound: a batch without system text reads nothing, a project's prompts are read at most
  once a minute (also when it has none, and then nothing is compared), at most 500 texts, each
  distinct system text of a batch once and at most 20 of them, and only the first 100,000 characters
  of a system text. Content that arrives later than its span (a log
  record joined after the span is stored) is not matched.
- **Prompts in code** (`code_agents.prompts`) get a pull request on `ratel/prompt-edit-<id>`, never a
  publish. An open pull request is `applying`, never shipped. Without a linked repository, write
  access, or the prompt's text in the agent's folder, the fix is `blocked` with the reason.
- **Invalidation.** The fix's content key (`agents/fix-requests/key.ts`) includes the base version,
  the candidate and the live version, so an edit of the candidate or a new live version closes an
  open request as obsolete. A live version past the base makes the fix `revising` ("The live prompt
  changed since this draft").
- **A run can pin prompt versions (RTL-2304).** A sandbox run's token reads `/v1/agent-config` of
  its own project, read-only, while the run lives (#810). A run started with prompt pins (a prompt
  name → a `prompt_versions` id, a version or a candidate) gets that version of the prompt; nobody
  else does, so a candidate is still never served to live traffic. Each read is kept on the run
  (`sandbox_run_config_reads`), so the version a run really used is known, and a run that read
  nothing used its code fallback.
- **A proposed edit is tested before a person is asked (RTL-2304, `views/fix-tests/`).** The
  reconcile job runs the eval that read the prompt two times on the same cases: the base version
  pinned (baseline) and the candidate pinned. The fix is ready only when each run read its pinned
  version from Ratel, the test is of the fix and the eval as they are now, at least 5 cases were
  compared, none regressed and at least one went from fail to pass (a config read alone does not prove that the agent uses the prompt). Each failed gate says what needs attention. The test never publishes
  and never approves.

## Consequences

- A person can read the exact change from the exact text that failed, approve and publish it with
  one explicit act, and restore the earlier version.
- An inferred version can be wrong for a project with several agents or prompts; the panel and
  `get_fix` say so. The SDK's span attributes make it exact without a change here.
- The history grows by one row per write. A prompt is written by people and by the proposals, not
  by traffic, so the growth is small.
