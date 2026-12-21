# 33. The project agent investigates each alert fire, on its incident and in the alert's Slack thread

## Status

Accepted (RTL-2428, epic RTL-2423). It shipped behind the `alertInvestigation` flag (`FF_ALERT_INVESTIGATION`), now removed: it is on for every project with a model. Decisions 6 and 7 describe the flag period.

## Context

The system routine "Event triage" (ADR-0016, spec 6.3) already triggers on `alert.fired`: the cheap
model triages (`NO_ACTION` or `INVESTIGATE`), then the strong model investigates and may open cards
in Needs you. Nothing links that run to the fire's incident (ADR-0032) or to the alert's Slack
message. A person who reads the incident or the Slack alert does not see what the agent found.

## Decision

1. **Reuse the event triage run.** No new routine, model feature, budget or prompt. The run of an
   `alert.fired` event is tied to the incidents of its fires: the run's outbox events
   (`agent_events`, dedupe key `alert:<alert_events id>`) lead to `alert_incidents.fire_event_id`.
   Budgets, the drain gate, the triage, the model kit and the run's tools stay those of the runtime.
2. **Keep the triage.** The cheap model's `NO_ACTION` ends the run as today. Its reason is stored on
   the incident as `skipped` (`triage_no_action`) and replied in Slack, so a person sees why the agent
   did not look. Recommendation: keep the triage on. A fire is high severity, but a blip, a recovery
   in the same window or a fire that an open card covers is common, and the strong model costs about
   ten times more. Revisit when the stored skip reasons show the triage drops real incidents.
3. **The finding is stored on the incident** (`alert_incident_investigations`, migration 0161, owned
   by `views/incidents`): one row per incident with the status (`pending`, `running`, `done`,
   `failed`, `skipped` with a reason), the summary in Markdown (the run's last answer), the error, the
   routine run and thread ids, the cards the run opened or updated (id, kind, title), and the times.
   - `pending`: the `alert_investigations` drain step saw the new incident; its run has not started.
   - `running`: the run started (`runtime/job.ts`, `alertInvestigationRun`), from `pending`, or from
     `agent_off` or `not_started`. An investigation that ended keeps how it ended, also when the
     same job runs again.
   - At the run's end (`onFinish`): `done`, `skipped (triage_no_action)` or `failed` (the run failed
     or stopped, with the reason, such as its budget).
   - `skipped (agent_off)`: the project's event triage routine is off or not installed.
   - `skipped (not_started)`: no run took the fire within 2 hours (for example, a second fire of the
     same rule inside one 5-minute trigger window, which the trigger dedupes). A `running` row whose
     run never ended is `failed` after 2 hours.
   - With no model in the deployment, the agents' drain steps do not run (drain gate): an incident has
     no investigation row, and `get_incident` shows `investigation: null`.
4. **The Slack reply goes in the thread of the alert message**, once per Slack-app destination. The
   alert's notifier keeps each app message's channel and `ts` (`alert_slack_messages`) at send time,
   for every send (the flag is not read there: a flag turned on during an incident still threads).
   The drain step claims each reply (`alert_investigation_replies`) before the post, counts the
   attempt, and marks it posted; a refused post is tried on the next ticks, three attempts at most.
   It replies only a finding (`done`) or the triage's reason, within 24 hours of the end. The reply
   has the incident link and the link of each card (the run's thread in the Agent tab).
5. **A webhook destination gets nothing more.** An incoming webhook cannot reply in a thread, and a
   second top-level message would read as a new alert. The finding is on the incident.
6. **MCP**: `get_incident` shows `investigation` (null when there is none) with the flag on. With
   the flag off, its output is as before.
7. **Flag off is today's behavior**: no hook on the run, no row, no reply, no change to
   `get_incident`. Only the `ts` of the app's alert messages is kept (decision 4). With the flag off
   for every organization, the drain step reads nothing. Otherwise it reads the projects with an
   incident or a finding of the last day first, decides the flag for each, and reads only the rows
   of the projects with it on: the incidents of flag-off projects never fill its reads.

## Consequences

- The incident page (RTL-2426) shows the investigation from `getInvestigation`, and its address is
  `incidentHref` (`/project/<id>/alerts/incidents/<incidentId>`), which the reply links to.
- The run's answer is model text: it is escaped in Slack and is data on MCP.
- A fire whose run carries several fires (one run per trigger window) gives the same finding to each
  of their incidents.
- The flag cleanup removes the flag and its gate and keeps the on path.
