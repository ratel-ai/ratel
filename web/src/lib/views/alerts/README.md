# Alerts

A project's alert rules. A rule is one query object (a widget's,
without dimensions), an operator, a threshold and a window. Core-owned.

| Table | Holds |
|---|---|
| `alert_rules` | a rule and its current state (migration 0051) |
| `alert_destinations` | where messages go: a channel of the organization's Slack workspace (`../slack`), or a webhook, its URL sealed for the row, and the last 4 characters (migrations 0052 and 0053) |
| `alert_rule_destinations` | which destinations a rule notifies |
| `alert_rule_dashboards` | the dashboards pinned on a rule (10 at most, the project's own), which its incidents show (migration 0160) |
| `alert_events` | one row per state change, with the condition and the value of that time. A row with a notice is also the outbox of its message. Kept 90 days (index of migration 0054) |
| `alert_slack_messages` | where the Slack app posted an event's message at a channel destination: the channel and its `ts`, so the agent's investigation replies in its thread (migration 0161, ADR-0033). Written for every app post; a webhook's message has no row. It goes with its event and its destination |

| File | Holds |
|---|---|
| `types.ts` | the rule, the states and the limits; safe for the browser |
| `domain.ts` | `nextState`, `breaches`, the evaluation window and interval; pure |
| `parse-rule.ts` | `parseRule`: a rule from outside; its name is one line of plain text (no line break, control character or direction mark; `contracts/json-text.ts`), as a webhook destination's is; its query passes the same contract as a widget's. A rule is RQL (kind `sql`), with the metric form's selection (ungrouped) when the form wrote the text: `parseAlertQuery` reads an ungrouped metric (an older stored rule, or a caller's) as `alertFormQuery` of it, and the next save writes that shape. The text is compiled at save and must give one row with one number (`sqlAlertProblem`). It also needs the content access (`content`) of the person or the key that saves it (`synthesis/rql/README.md`, Content access) |
| `sql-value.ts` | `measureSqlValue`: the value of an RQL rule over its window on the read-only RQL path, or the error that marks it failing. The evaluator reads on the reserved alert path (`reserved`, so `purpose: "alert"`): a gate of its own, one query per project, and a timeout of `RQL_LIMITS.alertTimeoutMs` (2 s), so a busy dashboard never fails a rule. A preview of the form stays on the interactive path, so it never queues in front of a rule. It reads by known time (`by: "known"`: `traces.known_at`, `scores.scored_at`), so a late trace counts when it arrives, and a sum of nothing is 0 (`coalesce`), as the metric form gave (`metric-rql-parity-suite.ts`) |
| `store.ts` | the reads and writes of rules and their history; `deleteAlertRule` resolves the rule's open incident (`rule_deleted`) in its transaction; `pruneAlertEvents`: the retention; `listAlertingRules`: the rules that alert now, for the Overview; `listAddedAlertRules`: the rules added lately that do not, which the setup Overview keeps in view |
| `evaluate.ts` | `evaluateAlerts`: the due rules under an advisory lock, one transaction each, one rule of each project in turn, and at most `PROJECT_TIME_BUDGET_MS` (5 s) of a tick for one project's rules. Every rule reads its RQL value before its transaction, on the alert path; what a rule reads of captured text is the project's content reading at that moment; a refusal sets `last_error` (failing: no state change, no message) and the next read clears it. In the rule's transaction, a fire opens an incident, a recovery resolves it, and a value while it is open may be its peak (`../incidents`) |
| `deliver.ts` | `deliverAlerts`: claims and sends the pending messages; each notice names the incident its fire opened or its recovery resolved (`incidentId`, by the event ids the incident keeps) |
| `notifier.ts` | the `AlertNotifier` port, with `memoryNotifier` for tests; a send's outcome may carry a `followUp`, run after the record |
| `actions.ts` | `changeAlert`: one change by a person, after membership and a support-session check |
| `destinations.ts` | the reads and writes of destinations; only `webhookOf` opens a URL |
| `draft-actions.ts` | `draftAlert`: one alert drafted from a sentence, or from a description of the agent, on the project agent's model (`alert_draft`), under the limits of Ask in words (`views/ask/agent-draft.ts`); it saves nothing |
| `words.ts` | The pure part of `draftAlert`: the request (a closed set of trace measures) and the check of the answer; the query is built from the metric, never written by the model |
| `destination-actions.ts` | `changeDestination`: add a channel or a webhook, test and remove, after the same checks as `changeAlert` |
| `slack-url.ts` | `parseSlackWebhook`: the one address check, on save and again before each send |
| `slack.ts` | `slackNotifier`, the notifier the step uses, and `postTo`: by the Slack app (`../slack`) or by webhook. A channel of the app gets the text of a fire, then its chart (`chart.ts`) as a file. An app post that arrived keeps its channel and `ts` (`recordMessage`); a failed write of it never fails the message |
| `chart.ts` | `alertChartImage`: the PNG of a fired rule of the metric form, its metric before the fire with the threshold and the fire point; `loadAlertSeries`: its buckets, read as the text of the form's selection by buckets of the step, on the reserved alert path; `renderChartPng`: SVG to PNG with resvg (`@resvg/resvg-js`, a native addon outside the server bundle) and the Geist files of `@ratel/brand` (a server image has no system fonts; without them it throws, and the message goes without a chart) |
| `chart-scene.ts` | the pure part of the chart: `chartFrame` (6 windows before the fire, an hour at least, a day at most, in buckets of 5, 15 or 60 minutes), `chartPoints` (the rolling total of a window for a count or a sum, the bucket's value otherwise), `chartScene` (where each mark and label goes, in the metric's unit) and `sceneSvg` |
| `slack-messages.ts` | `recordSlackMessage` and `slackMessagesOf`: the `alert_slack_messages` rows |
| `slack-message.ts` | the fire, recovery and test messages; `slackNoticeMessage` builds a notice's links on the deployment's origin. The last line links to the incident first (`Open the incident`, when the notice names one), then to the traces (a fire: `See the matching traces`; a recovery: `See the traces`, `alertTracesHref`), then to the alert (`Open the alert`). A name is plain text on one line there: `&`, `<` and `>` are escaped, `*`, `_`, `~` and a backtick are shown as characters that look like them (Slack has no escape for them), and a line break is a space |
| `webhook-post.ts` | one POST with a deadline and no redirect, on `node:https`: a `fetch` span carries the URL |
| `trace-check.ts` | `alertTraceCheck`: a rule's per-trace check, which traces (or scorer results) of a window fail it, as the Traces filter clause, as an RQL condition and in words; pure. Above an error rate: the failed traces. Above a latency (p50, p95), a time to first token, or an average, p50 or p95 of cost or tokens: the traces at or over the threshold (`minDurationMs`, `minTtftMs`, `minCostUsd`, `minTokens`). A scorer's pass rate: its failed results (passed ones for a rule above); a scorer's average: its results under (over) the threshold; a scorer's count: all its results. A count, a sum, the tool calls and steps, the context measures, a rule below and Custom text: every trace of the window. Null for a malformed query |
| `format.ts`, `links.ts` | how an alert reads, and the pages' addresses (`incidentHref`: an incident's page); safe for the browser. A rule's `range` replaces the window before its time, as an incident's whole window does. `alertTracesHref`: the matching traces of a rule at a time, the Traces page with the rule's filter (`queryFilter`) and its check, from one window before its window (an hour at most) to the time; a recovery drops the check (`alertMatchingCheck`, `withoutCheck`) and keeps every row the rule reads, a scorer rule's scorer too. A scorer rule opens `alertExploreHref` instead: the Traces filter has no scorer. `alertExploreHref`: the same rows in Explore, one RQL table panel (`alertMatchingRql`, 100 rows, newest first) over `alertMatchingRange`. Null for a malformed query |
| `preview.ts` | `loadAlertPreview`: for a rule of the form, its last 7 days through RQL (the text of its selection by bucket); for a Custom text, its value now or its error. `RQL_ONLY`: kind sql reads through the RQL pool, as the incident page does |
| `changes.ts` | "Changes before this alert": `lastFiredAt` (the newest change to `alerting`) and `changesBeforeAlert`, the pushes, merged pull requests and finished deployments of the linked repositories in the 60 minutes before, read through `listGithubEvents`; the page renders them with `components/console/repositories/ChangesBeforeAlert.tsx` |
| `register.ts` | the `alerts_evaluate` before-step of the drain: evaluate, then deliver; the `alert_events_prune` after-step |

Rules:

- The states are `ok`, `alerting` and `no_data`. A value on the threshold does not alert.
- An alert reads what became known in its window: a trace by `updated_at` of its summary (it ends
  before it is known), a scorer result by `scored_at`. So a trace longer than the window counts.
  Dashboards and the form's chart read by the start of the trace. A trace whose summary is written
  again (a late span) counts again. Captured prompts (`context_*`) count by their own time.
- The matching traces (the alert page's "Matching traces" of the current window and of each fire,
  the `See the traces` link of a message, and `get_alert_traces` of MCP) list traces by their
  start, while the alert reads by known time, after a trace ends. So the link starts one window
  before the alert's window (an hour at most): a slow trace that pushed a latency over is on it.
  The link can also show traces that ended before the window. The Traces page reads failed as
  "a span failed" (`has_error`); the Explore table reads the error rate's own condition
  (`coalesce(root_error, has_error)`). A threshold check keeps a trace at the threshold too.
- A count or a sum of nothing is 0, which is a value: "Traces below 10" alerts on silence. A rate, an
  average or a percentile of nothing is `no_data`.
  A rule whose stored query is malformed needs
  attention: the pages say why, and a tick skips it and keeps its state.
- A fire and a recovery are one message each. `no_data` sends nothing and keeps `firing`, so an
  alert that loses its data neither fires twice nor loses its recovery.
- A rule is evaluated each tick (60 seconds), about every 5 minutes for a window of a day.
- The chart of a fire (Slack app channels only; a webhook and RQL text get the text only): its
  read waits 3 seconds at most, on the reserved alert path, by the start of a trace as the form's
  chart. The text goes first. The chart is the send's follow-up (`NoticeOutcome.followUp`), which
  `deliverAlerts` runs after it kept `sent_to`: a process that dies during it never repeats the
  text. It goes once, at best, and holds the delivery 6 seconds at most for each channel
  (`CHART_UPLOAD_MS`): no chart, a slow or failed read, a failed render, an install without
  `files:write` (`missing_scope`, no call), a channel the app cannot join (`not_in_channel`), a slow
  or failed upload is a log line, and the message stays sent. A retry skips a channel that has the
  text, so it repeats neither. A chart's failure never sets the channel's `access_error`.
- A message still pending after a day expires unsent (`failed`, with a log): a message that late says nothing of now.
- A message is tried 4 times at most (the first and 3 more), one per tick. `sent_to` keeps a retry
  from repeating it where it arrived. A process that dies between a send and its record can repeat
  that message: the claim ends after 2 minutes.
- A project has 100 rules and 20 destinations at most. The count and the insert are one
  transaction under the project's advisory lock (`platform/db/project-lock.ts`), so creates at the
  same time never pass them (`concurrency.test.ts`, with `TEST_POSTGRES_URL`).
- A change of the rule evaluates it on the next tick. A paused rule is not evaluated.
- A webhook URL is a secret: sealed with `platform/secret-box` (needs `RATEL_SECRET_KEY`), never read
  back, never in a log, an event, an error or an answer. An error keeps Slack's status and code only.
- A channel that the app cannot post to is saved too, with what to do. Its `access_error` is Slack's
  code of the last refusal; a post that arrives clears it.
- The history keeps 90 days (the owner's choice). Each tick, `alert_events_prune` deletes one batch
  of 5,000 older rows at most, the oldest first, whatever `DATA_RETENTION_ENABLED` says: the history
  is the alerts' own log and outbox, not telemetry. A message still pending is never pruned.
- A fire opens an incident and its recovery resolves it (`../incidents`, ADR-0032). The incident
  follows `firing`: `no_data` and a pause keep it open, a delete resolves it.
- Events: `feature.alerts.fired`, `.recovered`, `.incident_opened`, `.incident_resolved`, `.delivery_failed`, `.skipped` (one per rule and process), `.changed` and
  `.destination_changed`, with ids only.
