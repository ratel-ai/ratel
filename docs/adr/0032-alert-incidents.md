# 32. An alert fire opens an incident that its recovery resolves

## Status

Accepted (RTL-2425, epic RTL-2423).

## Context

An alert rule has a state (`ok`, `alerting`, `no_data`), a `firing` flag and a history
(`alert_events`): one row per state change, which is also the outbox of the fire and recovery
messages. Nothing holds "this fire" as one thing. The incident page (RTL-2426), the Slack message and
the agent's investigation (RTL-2428) need one record to hang off: what fired, when, how bad it got,
when it ended, and which dashboards to look at. Sentry calls this record an incident.

## Decision

1. **One incident per fire.** The evaluator opens an incident (`alert_incidents`) in the transaction
   that writes the fire's `alert_events` row, and resolves it in the transaction of the recovery's
   row. So an incident and its event commit together, or not at all.
2. **An incident follows `firing`.** A rule has an open incident exactly while `firing` is true. A
   partial unique index allows one open incident per rule. `no_data` keeps it open, as it keeps
   `firing`. A **paused** rule keeps it open too: a pause does not clear `firing`, and a resume that
   still breaches sends no new fire. Resolving on a pause would leave a firing rule with no incident.
3. **A deleted rule resolves its incident** (`resolution = 'rule_deleted'`) in the transaction of the
   delete, under the rule's row lock. The incident stays: `rule_id` becomes null, and the rule's name
   and condition are on the incident.
4. **The incident keeps the condition of its fire**: the rule's name, query, operator, threshold and
   window. A later edit of the rule does not change what fired. It keeps the fire value, the peak
   value while open (the highest for `above`, the lowest for `below`, with its time, updated by each
   evaluation while the rule's query, operator and window are those of the fire), and the ids of the
   fire and recovery events. A fire first resolves an incident of the rule left open: a rule never
   has two, and a stale one never absorbs a new fire.
5. **Related dashboards** are read, not stored: the dashboards pinned on the rule
   (`alert_rule_dashboards`, at most 10, the project's own), then each dashboard with a widget on
   the rule's measure whose filters, with the dashboard's, are no narrower than the rule's. A rule of
   Custom RQL text has no measure: only its pins.
6. **Retention** follows the alert history: 90 days after the resolution, in bounded batches, each
   tick, whatever `DATA_RETENTION_ENABLED` says. An open incident is never pruned. The event ids
   become null when the history prunes their rows, or when a rule's delete takes its history.
7. **No flag.** Alerts are generally available since `customMonitoring` was removed (#536), and
   incidents ride with them.
8. **Events** `feature.alerts.incident_opened` and `feature.alerts.incident_resolved` carry ids only,
   for a fire, a recovery and a delete.
9. The migration opens an incident for each rule that fires already, from its last fire event.

## Consequences

- The MCP server lists a project's incidents (`list_incidents`, open first) and reads one
  (`get_incident`) as its console page shows it (RTL-2426): its timeline, its links and its related
  dashboards.
- An incident's window runs from where the traces of its fire start (one window before the rule's
  window, an hour at most, as the fire's traces link does) to its resolution (or now). Its
  traces, its matching traces (the rule's per-trace check, RTL-2424), the rule's measure in
  Explore and its related dashboards open on that window. The Slack message links the incident
  first.
- A pause no longer means "the alert is over". A person who wants the incident closed deletes the
  rule, or waits for the recovery after a resume.
