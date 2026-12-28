# Incidents

One fire of an alert rule, open until its recovery ([ADR-0032](../../../../../docs/adr/0032-alert-incidents.md)).
Core-owned, with the alerts (`../alerts`). No flag: alerts are generally available.

| Table | Holds |
|---|---|
| `alert_incidents` | one row per fire: the rule's name and condition at the fire, the open and resolve times, why it resolved, the fire value, the peak and its time, and the fire and recovery event ids (migration 0160) |
| `alert_incident_investigations` | what the project agent found about an incident (`alertInvestigation`, [ADR-0033](../../../../../docs/adr/0033-alert-investigations.md), migration 0161): the status (`pending`, `running`, `done`, `failed`, `skipped` with `triage_no_action`, `agent_off` or `not_started`), the finding in Markdown, the error, the routine run and thread ids, the cards the run opened, and the times. It goes with its incident |
| `alert_investigation_replies` | the finding's reply in the Slack thread of the alert message, one per channel destination: claimed (with its attempt) before the post, `posted_at` once it arrived (migration 0161) |

The pins of a rule are `alert_rule_dashboards`, in `../alerts/schema.ts`: the rule owns them.

| File | Holds |
|---|---|
| `types.ts` | the incident, its resolutions and the related dashboard; safe for the browser |
| `schema.ts` | the table |
| `store.ts` | `openIncident`, `recordIncidentValue` and `resolveIncident`, which the evaluator calls in the transaction of the rule (and the delete, for `resolveIncident`); `listIncidents` (open first, then the newest; one rule's with `ruleId`); `getIncident` (with its related dashboards when asked); `incidentEvents`: the rule's state changes from the fire to the resolution; `pruneIncidents`: the retention |
| `related.ts` | `relatedDashboards`: the dashboards pinned on the rule, then those with a widget on its measure; `measureWidgetIds`: the widgets of a dashboard on the rule's measure, no narrower than the rule |
| `investigations.ts` | the investigation's reads and writes, called by the agents (`lib/agents/alert-investigations`): `incidentsFiredBy` (the incidents of a run's fires), `startInvestigations` (`running`, from `pending`, `running`, `agent_off` or `not_started` only: one that ended keeps how), `finishInvestigations` (the run's end, for its running rows), `recentProjects` (the projects with an incident or a finding of the last day: the step decides the flag for each, then reads their rows only), `incidentsWithoutInvestigation` and `openInvestigations` (`pending`, or `skipped`), `expireInvestigations` (`not_started` and lost runs, after 2 hours), `repliesDue`, `claimReply` and `settleReply` (the Slack replies of the last day, 3 attempts at most), and `getInvestigation` |
| `register.ts` | the `alert_incidents_prune` after-step |
| `page.ts` | the incident page's read model (RTL-2426), which `get_incident` returns too: `readIncident` (the incident, its timeline, its window, its links and its related dashboards with their address on its window); `loadIncidentChart` (the rule's measure around it, through RQL) and `loadIncidentMatches` (the rows of its matching RQL over its window), which the page reads apart |
| `links.ts` | the page's addresses, over the incident's window (from where the traces of its fire start, one window before the rule's window and an hour at most, to the resolution, or now): the alert, the traces with the rule's filter, the matching traces (the rule's check, `../alerts/trace-check.ts`) on Traces and in Explore, the rule's measure in Explore (Open in Explore) and a related dashboard with `range=exact`; pure |
| `view.ts` | `incidentTimeline` (the fire and the peak from the incident, the no data, data again and recovery from the history; a resolution without its event is still a moment), `incidentChartRange` (the day before to 6 hours after, by the hour; by the day past 5 days or without hours) and `incidentDurationText`; pure |

Rules:

- A fire opens an incident; the recovery resolves it (`recovered`). Both in the transaction of the
  `alert_events` row. A rule has one open incident at most (a partial unique index).
- An incident follows the rule's `firing`: `no_data` and a pause keep it open. A deleted rule
  resolves it (`rule_deleted`), and the incident stays with `rule_id` null.
- Each evaluation while it is open may move the peak: the highest value for `above`, the lowest for
  `below`. Only while the rule's query, operator and window are those of the fire: after such an
  edit, its values are of another measure, and the peak stays.
- A later edit of the rule does not change the incident: it keeps the condition of its fire.
- A fire first resolves an incident of the rule still open (`recovered`, no recovery event): the
  rule did not fire meanwhile, as when a process of an older release wrote the recovery.
- Related dashboards are read now, not stored. A widget is related when it shows the rule's measure
  (any aggregation, grouped or not, the same scorer) and each filter clause it or its dashboard sets
  is the rule's, with the same values: so it shows every trace the rule counted. A rule of Custom
  text has its pins only.
- Retention: 90 days after the resolution, 5,000 rows a tick at most, the oldest first. An open
  incident is never pruned.
- Events: `feature.alerts.incident_opened` and `.incident_resolved`, with ids only: from
  `../alerts/register.ts` for a fire and a recovery, and from `changeAlert` for a delete.
- The console: the incident page `/project/<id>/alerts/incidents/<incidentId>`
  (`components/console/incidents/`), the open incident and the rule's incidents on the alert page,
  and the Slack message, which links the incident first.
- MCP: `list_incidents` (`alertId` keeps one rule's) and `get_incident` (the page's read model,
  `mcp/operations/monitoring/alerts.ts`). Read only: no console action changes an incident.
  With `alertInvestigation` on, `get_incident` has `investigation` (null when there is none): the
  status, the finding, the run's thread link and the cards.
- The incident's page address is `incidentHref` (`../alerts/links.ts`); the Slack reply links to it.
