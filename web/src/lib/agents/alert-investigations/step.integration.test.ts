import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { sealSecret } from "@/lib/platform/secret-box";
import { recordSlackMessage } from "@/lib/views/alerts/slack-messages";
import {
  finishInvestigations,
  getInvestigation,
  startInvestigations,
} from "@/lib/views/incidents/investigations";
import { slackCaller } from "@/lib/views/slack/api";
import { SLACK_BOT_SCOPES } from "@/lib/views/slack/app";
import { fakeSlack } from "@/lib/views/slack/test-support";
import { alertEventIdsOf } from "./run";
import { type AlertInvestigationsStepDeps, runAlertInvestigations } from "./step";

const KEY = "k".repeat(64);
const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const OFF = "33333333-3333-4333-8333-333333333333";
const RULE = "44444444-4444-4444-8444-444444444444";
const OFF_RULE = "45444444-4444-4444-8444-444444444444";
const CHANNEL = "66666666-6666-4666-8666-666666666666";
const RUN = "88888888-8888-4888-8888-888888888888";
const THREAD = "99999999-9999-4999-8999-999999999999";
const NOW = new Date("2026-12-21T10:00:00Z");

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;
let slack: Awaited<ReturnType<typeof fakeSlack>>;

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema }) as unknown as ReturnType<typeof getDb>;
  slack = await fakeSlack();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values
      ('${PROJECT}', '${ORG}', 'Agent', 'agent'), ('${OFF}', '${ORG}', 'Off', 'off');
    insert into alert_rules (id, project_id, name, query, operator, threshold, window_minutes, created_by, updated_by) values
      ('${RULE}', '${PROJECT}', 'Errors', '{}', 'above', 0.5, 5, 'u', 'u'),
      ('${OFF_RULE}', '${OFF}', 'Errors', '{}', 'above', 0.5, 5, 'u', 'u');
    insert into alert_destinations (id, project_id, name, kind, team_id, channel_id, created_by)
      values ('${CHANNEL}', '${PROJECT}', '#ops', 'slack_channel', 'T1', 'C1', 'u');
  `);
});
beforeEach(async () => {
  slack.received = [];
  slack.json({ ok: true, ts: "1700000000.000200" });
  await client.exec(
    "delete from alert_incidents; delete from alert_events; delete from agent_routines; delete from agent_events",
  );
});
after(async () => {
  slack.close();
  await client.close();
});

test("with the flag off, the step writes nothing and posts nothing", async () => {
  await triageRoutine(PROJECT, true);
  const { incidentId, eventId } = await fire(RULE, PROJECT);
  await slackMessage(eventId);
  // A finished investigation from before the switch went off is not replied either.
  await startInvestigations(
    { projectId: PROJECT, incidentIds: [incidentId], routineRunId: RUN, threadId: THREAD },
    NOW,
    db,
  );
  await finishInvestigations(THREAD, { status: "done", summary: "Found.", cards: [] }, NOW, db);
  const fresh = await fire(RULE, PROJECT, new Date(NOW.getTime() + 1));
  const result = await runAlertInvestigations(deps({ enabled: async () => false }));
  assert.equal(await getInvestigation(fresh.incidentId, db), null);
  assert.equal(slack.received.length, 0);
  assert.deepEqual(result, {
    alertInvestigationsOpened: 0,
    alertInvestigationsSkipped: 0,
    alertInvestigationsExpired: 0,
    alertInvestigationRepliesPosted: 0,
    alertInvestigationRepliesFailed: 0,
  });
});

test("with the flag off for every organization, the step reads nothing", async () => {
  let asked = 0;
  const result = await runAlertInvestigations(
    deps({
      offForAll: () => true,
      db: () => {
        asked += 1;
        return db;
      },
    }),
  );
  assert.equal(asked, 0);
  assert.equal(result.alertInvestigationsOpened, 0);
});

test("the incidents of flag-off projects never hold back a flag-on project's", async () => {
  await triageRoutine(PROJECT, true);
  // More new incidents in a flag-off project than one tick reads.
  await client.query(
    `insert into alert_incidents (project_id, rule_id, rule_name, query, operator, threshold, window_minutes,
       opened_at, resolved_at, resolution, fire_value, peak_value, peak_at)
     select $1, $2, 'Errors', '{}', 'above', 0.5, 5, $3::timestamptz - (n || ' seconds')::interval, $3, 'recovered', 0.7, 0.7, $3
     from generate_series(1, 600) n`,
    [OFF, OFF_RULE, new Date(NOW.getTime() - 3_600_000)],
  );
  const on = await fire(RULE, PROJECT);
  await runAlertInvestigations(deps({ enabled: async ({ projectId }) => projectId === PROJECT }));
  assert.equal((await getInvestigation(on.incidentId, db))?.status, "pending");
});

test("a fire waits for its run, or is skipped when the project's triage is off", async () => {
  await triageRoutine(PROJECT, true);
  await triageRoutine(OFF, false);
  const on = await fire(RULE, PROJECT);
  const off = await fire(OFF_RULE, OFF);
  const result = await runAlertInvestigations(deps());
  assert.equal((await getInvestigation(on.incidentId, db))?.status, "pending");
  const skipped = await getInvestigation(off.incidentId, db);
  assert.deepEqual([skipped?.status, skipped?.skipReason], ["skipped", "agent_off"]);
  assert.equal(result.alertInvestigationsOpened, 1);
  assert.equal(result.alertInvestigationsSkipped, 1);
});

test("a finding is replied once in the thread of the alert message, with the incident's link", async () => {
  await triageRoutine(PROJECT, true);
  const { incidentId, eventId } = await fire(RULE, PROJECT);
  await slackMessage(eventId);
  await runAlertInvestigations(deps());
  // The run of the fire: its outbox event leads to the fire's incident.
  await client.query(
    `insert into agent_events (id, project_id, organization_id, source, type, occurred_at, subjects, payload, severity, dedupe_key)
     values ($1, $2, $3, 'alerts', 'alert.fired', $4, '[]', '{}', 'high', $5)`,
    [RUN, PROJECT, ORG, NOW, `alert:${eventId}`],
  );
  assert.deepEqual(await alertEventIdsOf(PROJECT, [RUN, THREAD], db), [eventId]);
  await startInvestigations(
    { projectId: PROJECT, incidentIds: [incidentId], routineRunId: RUN, threadId: THREAD },
    NOW,
    db,
  );
  await runAlertInvestigations(deps());
  assert.equal(slack.received.length, 0, "nothing is said while it runs");
  await finishInvestigations(
    THREAD,
    {
      status: "done",
      summary: "The search tool times out.",
      cards: [{ id: RUN, kind: "proposal", title: "Raise the timeout" }],
    },
    NOW,
    db,
  );
  const first = await runAlertInvestigations(deps());
  const second = await runAlertInvestigations(deps());
  assert.deepEqual(
    [first.alertInvestigationRepliesPosted, second.alertInvestigationRepliesPosted],
    [1, 0],
  );
  assert.equal(slack.received.length, 1);
  const [reply] = slack.received;
  assert.equal(reply.path, "/api/chat.postMessage");
  assert.equal(reply.authorization, "Bearer xoxb-s3cret");
  assert.deepEqual([reply.params.channel, reply.params.thread_ts], ["C1", "1.1"]);
  assert.match(reply.params.text, /The search tool times out\./);
  assert.match(reply.params.text, /Proposal: <https:\/\/ratel\.test\/project\/.*\/agent\?thread=/);
  assert.match(
    reply.params.text,
    new RegExp(
      `<https://ratel.test/project/${PROJECT}/alerts/incidents/${incidentId}\\|Open the incident>`,
    ),
  );
});

test("a refused reply is tried again on the next drains, then given up", async () => {
  await triageRoutine(PROJECT, true);
  const { incidentId, eventId } = await fire(RULE, PROJECT);
  await slackMessage(eventId);
  await startInvestigations(
    { projectId: PROJECT, incidentIds: [incidentId], routineRunId: RUN, threadId: THREAD },
    NOW,
    db,
  );
  await finishInvestigations(THREAD, { status: "done", summary: "Found.", cards: [] }, NOW, db);
  slack.json({ ok: false, error: "not_in_channel" });
  for (let drain = 0; drain < 5; drain += 1) await runAlertInvestigations(deps());
  assert.equal(slack.received.length, 3);
});

function deps(over: Partial<AlertInvestigationsStepDeps> = {}): AlertInvestigationsStepDeps {
  return {
    db: () => db,
    now: () => NOW,
    offForAll: () => false,
    enabled: async () => true,
    origin: () => "https://ratel.test",
    workspace: () => ({
      connection: async () => ({
        organizationId: ORG,
        teamId: "T1",
        teamName: "Acme",
        lost: false,
        sealedToken: sealSecret("xoxb-s3cret", `slack_connections:${ORG}`, KEY),
        scopes: [...SLACK_BOT_SCOPES],
      }),
      markLost: async () => {},
      call: slackCaller(slack.url, 2_000),
      key: KEY,
    }),
    ...over,
  };
}

async function triageRoutine(projectId: string, enabled: boolean) {
  await client.query(
    `insert into agent_routines (project_id, organization_id, name, kind, scope, origin, system_key, enabled, budget_usd, instructions)
     values ($1, $2, 'Event triage', 'triggered', 'project', 'system', 'event_triage', $3, 0.2, 'x')`,
    [projectId, ORG, enabled],
  );
}

async function slackMessage(eventId: string) {
  await recordSlackMessage(
    {
      eventId,
      destinationId: CHANNEL,
      organizationId: ORG,
      teamId: "T1",
      channelId: "C1",
      ts: "1.1",
    },
    db,
  );
}

async function fire(ruleId: string, projectId: string, at = new Date(NOW.getTime() - 60_000)) {
  await client.query(
    `update alert_incidents set resolved_at = $1, resolution = 'recovered' where resolved_at is null and rule_id = $2`,
    [at, ruleId],
  );
  const {
    rows: [event],
  } = await client.query<{ id: string }>(
    `insert into alert_events (rule_id, from_state, to_state, value, operator, threshold, window_minutes, at, notice, delivery)
     values ($1, 'ok', 'alerting', 0.7, 'above', 0.5, 5, $2, 'fire', 'sent') returning id`,
    [ruleId, at],
  );
  const {
    rows: [incident],
  } = await client.query<{ id: string }>(
    `insert into alert_incidents (project_id, rule_id, rule_name, query, operator, threshold, window_minutes,
       opened_at, fire_value, peak_value, peak_at, fire_event_id)
     values ($1, $2, 'Errors', '{}', 'above', 0.5, 5, $3, 0.7, 0.7, $3, $4) returning id`,
    [projectId, ruleId, at, event.id],
  );
  return { incidentId: incident.id, eventId: event.id };
}
