# Incidents

One fire of an alert rule, open until its recovery ([ADR-0032](../../../../../docs/adr/0032-alert-incidents.md)).
Core-owned, with the alerts (`../alerts`). No flag: alerts are generally available.

| Table | Holds |
|---|---|
| `alert_incidents` | one row per fire: the rule's name and condition at the fire, the open and resolve times, why it resolved, the fire value, the peak and its time, and the fire and recovery event ids (migration 0160) |

The pins of a rule are `alert_rule_dashboards`, in `../alerts/schema.ts`: the rule owns them.

| File | Holds |
|---|---|
| `types.ts` | the incident, its resolutions and the related dashboard; safe for the browser |
| `schema.ts` | the table |
| `store.ts` | `openIncident`, `recordIncidentValue` and `resolveIncident`, which the evaluator calls in the transaction of the rule (and the delete, for `resolveIncident`); `listIncidents` (open first, then the newest); `getIncident` (with its related dashboards when asked); `pruneIncidents`: the retention |
| `related.ts` | `relatedDashboards`: the dashboards pinned on the rule, then those with a widget on its measure; `measureWidgetIds`: the widgets of a dashboard on the rule's measure, no narrower than the rule |
| `register.ts` | the `alert_incidents_prune` after-step |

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
- MCP: `list_incidents` and `get_incident` (`mcp/operations/monitoring/alerts.ts`). Read only: no
  console action changes an incident.
