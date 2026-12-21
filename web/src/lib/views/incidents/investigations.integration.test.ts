import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { recordSlackMessage } from "@/lib/views/alerts/slack-messages";
import {
  claimReply,
  expireInvestigations,
  finishInvestigations,
  getInvestigation,
  incidentsFiredBy,
  incidentsWithoutInvestigation,
  openInvestigations,
  REPLY_MAX_ATTEMPTS,
  recentProjects,
  repliesDue,
  settleReply,
  startInvestigations,
} from "@/lib/views/incidents/investigations";

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const RULE = "44444444-4444-4444-8444-444444444444";
const CHANNEL = "66666666-6666-4666-8666-666666666666";
const WEBHOOK = "77777777-7777-4777-8777-777777777777";
const RUN = "88888888-8888-4888-8888-888888888888";
const THREAD = "99999999-9999-4999-8999-999999999999";
const NOW = new Date("2026-12-21T10:00:00Z");

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema }) as unknown as ReturnType<typeof getDb>;
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
    insert into alert_rules (id, project_id, name, query, operator, threshold, window_minutes, created_by, updated_by)
      values ('${RULE}', '${PROJECT}', 'Errors', '{}', 'above', 0.5, 5, 'u', 'u');
    insert into alert_destinations (id, project_id, name, kind, team_id, channel_id, created_by)
      values ('${CHANNEL}', '${PROJECT}', '#ops', 'slack_channel', 'T1', 'C1', 'u');
    insert into alert_destinations (id, project_id, name, kind, sealed_url, last_four, created_by)
      values ('${WEBHOOK}', '${PROJECT}', 'Hook', 'webhook', 'sealed', 'ABCD', 'u');
  `);
});
beforeEach(async () => {
  await client.exec("delete from alert_incidents; delete from alert_events");
});
after(async () => {
  await client.close();
});

test("a fire's incident is found by its event, and its run makes it running", async () => {
  const { incidentId, eventId } = await fire(new Date(NOW.getTime() - 60_000));
  assert.deepEqual(await incidentsFiredBy(PROJECT, [eventId, RUN], db), [incidentId]);
  assert.deepEqual(await incidentsFiredBy(PROJECT, [], db), []);
  assert.equal(await getInvestigation(incidentId, db), null);

  await startInvestigations(
    { projectId: PROJECT, incidentIds: [incidentId], routineRunId: RUN, threadId: THREAD },
    NOW,
    db,
  );
  const running = await getInvestigation(incidentId, db);
  assert.equal(running?.status, "running");
  assert.equal(running?.threadId, THREAD);
  assert.deepEqual(running?.startedAt, NOW);
});

test("the run's end stores the finding and its cards, once", async () => {
  const { incidentId } = await fire(NOW);
  await startInvestigations(
    { projectId: PROJECT, incidentIds: [incidentId], routineRunId: RUN, threadId: THREAD },
    NOW,
    db,
  );
  const cards = [{ id: RUN, kind: "proposal" as const, title: "Raise the timeout" }];
  const later = new Date(NOW.getTime() + 60_000);
  assert.deepEqual(
    await finishInvestigations(
      THREAD,
      { status: "done", summary: "The **search** tool times out.", cards },
      later,
      db,
    ),
    [incidentId],
  );
  const done = await getInvestigation(incidentId, db);
  assert.deepEqual(
    [done?.status, done?.summary, done?.cards, done?.finishedAt],
    ["done", "The **search** tool times out.", cards, later],
  );
  // A second end of the same thread (a retried job) changes nothing that ended.
  assert.deepEqual(
    await finishInvestigations(THREAD, { status: "failed", error: "x", cards: [] }, later, db),
    [],
  );
  // A new run of a done incident does not start it again.
  await startInvestigations(
    { projectId: PROJECT, incidentIds: [incidentId], routineRunId: RUN, threadId: RUN },
    later,
    db,
  );
  assert.equal((await getInvestigation(incidentId, db))?.status, "done");
});

test("the triage's no-action is a skip with its reason", async () => {
  const { incidentId } = await fire(NOW);
  await startInvestigations(
    { projectId: PROJECT, incidentIds: [incidentId], routineRunId: RUN, threadId: THREAD },
    NOW,
    db,
  );
  await finishInvestigations(
    THREAD,
    { status: "skipped", skipReason: "triage_no_action", summary: "A blip.", cards: [] },
    NOW,
    db,
  );
  const skipped = await getInvestigation(incidentId, db);
  assert.deepEqual(
    [skipped?.status, skipped?.skipReason, skipped?.summary],
    ["skipped", "triage_no_action", "A blip."],
  );
  // A second start of a run that ended (a job that runs again) keeps how it ended.
  await startInvestigations(
    { projectId: PROJECT, incidentIds: [incidentId], routineRunId: RUN, threadId: THREAD },
    NOW,
    db,
  );
  assert.deepEqual(
    [
      (await getInvestigation(incidentId, db))?.status,
      (await getInvestigation(incidentId, db))?.summary,
    ],
    ["skipped", "A blip."],
  );
});

test("a run starts a waiting investigation, or one skipped before it came; never a failed one", async () => {
  const late = await fire(NOW);
  const off = await fire(new Date(NOW.getTime() + 1));
  const failed = await fire(new Date(NOW.getTime() + 2));
  await openInvestigations(
    [{ incidentId: off.incidentId, projectId: PROJECT, skipReason: "agent_off" }],
    NOW,
    db,
  );
  await openInvestigations([{ incidentId: late.incidentId, projectId: PROJECT }], NOW, db);
  await expireInvestigations(new Date(NOW.getTime() + 3 * 3_600_000), db);
  await startInvestigations(
    { projectId: PROJECT, incidentIds: [failed.incidentId], routineRunId: RUN, threadId: RUN },
    NOW,
    db,
  );
  await finishInvestigations(RUN, { status: "failed", error: "Stopped.", cards: [] }, NOW, db);
  await startInvestigations(
    {
      projectId: PROJECT,
      incidentIds: [late.incidentId, off.incidentId, failed.incidentId],
      routineRunId: RUN,
      threadId: THREAD,
    },
    NOW,
    db,
  );
  assert.deepEqual(
    await Promise.all(
      [late, off, failed].map(
        async ({ incidentId }) => (await getInvestigation(incidentId, db))?.status,
      ),
    ),
    ["running", "running", "failed"],
  );
});

test("new incidents wait for their run; an old wait and a lost run end", async () => {
  const fresh = await fire(new Date(NOW.getTime() - 60_000));
  const old = await fire(new Date(NOW.getTime() - 48 * 3_600_000));
  // Only the projects asked for.
  assert.deepEqual(await incidentsWithoutInvestigation(NOW, [RUN], db), []);
  assert.deepEqual(await recentProjects(NOW, db), [{ projectId: PROJECT, organizationId: ORG }]);
  const found = await incidentsWithoutInvestigation(NOW, [PROJECT], db);
  // Only the incidents of the last day: an older one was before the switch.
  assert.deepEqual(found, [
    { incidentId: fresh.incidentId, projectId: PROJECT, organizationId: ORG },
  ]);
  await openInvestigations([{ incidentId: fresh.incidentId, projectId: PROJECT }], NOW, db);
  await openInvestigations(
    [{ incidentId: old.incidentId, projectId: PROJECT, skipReason: "agent_off" }],
    NOW,
    db,
  );
  // Opening again keeps what is there.
  await openInvestigations(
    [{ incidentId: fresh.incidentId, projectId: PROJECT, skipReason: "agent_off" }],
    NOW,
    db,
  );
  assert.equal((await getInvestigation(fresh.incidentId, db))?.status, "pending");
  assert.deepEqual(
    [
      (await getInvestigation(old.incidentId, db))?.status,
      (await getInvestigation(old.incidentId, db))?.skipReason,
    ],
    ["skipped", "agent_off"],
  );
  assert.deepEqual(await incidentsWithoutInvestigation(NOW, [PROJECT], db), []);

  const late = new Date(NOW.getTime() + 3 * 3_600_000);
  assert.deepEqual(await expireInvestigations(late, db), { notStarted: 1, lost: 0 });
  assert.equal((await getInvestigation(fresh.incidentId, db))?.skipReason, "not_started");

  const lost = await fire(NOW);
  await startInvestigations(
    { projectId: PROJECT, incidentIds: [lost.incidentId], routineRunId: RUN, threadId: THREAD },
    NOW,
    db,
  );
  assert.deepEqual(await expireInvestigations(late, db), { notStarted: 0, lost: 1 });
  const failed = await getInvestigation(lost.incidentId, db);
  assert.equal(failed?.status, "failed");
  assert.match(failed?.error ?? "", /did not end/);
});

test("a finding is replied once per Slack message of the fire; a webhook has none", async () => {
  const { incidentId, eventId } = await fire(NOW);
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
  await startInvestigations(
    { projectId: PROJECT, incidentIds: [incidentId], routineRunId: RUN, threadId: THREAD },
    NOW,
    db,
  );
  assert.deepEqual(await repliesDue(NOW, [PROJECT], db), [], "nothing to say while it runs");
  await finishInvestigations(THREAD, { status: "done", summary: "Found.", cards: [] }, NOW, db);

  assert.deepEqual(await repliesDue(NOW, [], db), [], "no project asked, nothing due");
  const [due, ...rest] = await repliesDue(NOW, [PROJECT], db);
  assert.equal(rest.length, 0);
  assert.deepEqual(
    [due.incidentId, due.projectId, due.ruleName, due.message, due.investigation.summary],
    [
      incidentId,
      PROJECT,
      "Errors",
      { destinationId: CHANNEL, organizationId: ORG, teamId: "T1", channelId: "C1", ts: "1.1" },
      "Found.",
    ],
  );
  assert.equal(await claimReply(incidentId, CHANNEL, NOW, db), true);
  // A second drain neither sees it nor claims it while the first posts.
  assert.deepEqual(await repliesDue(NOW, [PROJECT], db), []);
  assert.equal(await claimReply(incidentId, CHANNEL, NOW, db), false);
  // A failed post is tried again, up to the cap.
  await settleReply(incidentId, CHANNEL, { ok: false, code: "ratelimited" }, db);
  assert.equal((await repliesDue(NOW, [PROJECT], db)).length, 1);
  for (let attempt = 2; attempt <= REPLY_MAX_ATTEMPTS; attempt += 1) {
    assert.equal(await claimReply(incidentId, CHANNEL, NOW, db), true);
    await settleReply(incidentId, CHANNEL, { ok: false, code: "ratelimited" }, db);
  }
  assert.deepEqual(await repliesDue(NOW, [PROJECT], db), []);
  assert.equal(await claimReply(incidentId, CHANNEL, NOW, db), false);

  // A posted reply is never due again.
  const second = await fire(new Date(NOW.getTime() + 1));
  await recordSlackMessage(
    {
      eventId: second.eventId,
      destinationId: CHANNEL,
      organizationId: ORG,
      teamId: "T1",
      channelId: "C1",
      ts: "2.2",
    },
    db,
  );
  await startInvestigations(
    { projectId: PROJECT, incidentIds: [second.incidentId], routineRunId: RUN, threadId: RUN },
    NOW,
    db,
  );
  await finishInvestigations(RUN, { status: "done", summary: "Again.", cards: [] }, NOW, db);
  assert.equal(await claimReply(second.incidentId, CHANNEL, NOW, db), true);
  await settleReply(second.incidentId, CHANNEL, { ok: true, ts: "2.3" }, db);
  assert.deepEqual(await repliesDue(NOW, [PROJECT], db), []);
  // A claim lost with its drain is taken again after a while.
  const third = await fire(new Date(NOW.getTime() + 2));
  await recordSlackMessage(
    {
      eventId: third.eventId,
      destinationId: CHANNEL,
      organizationId: ORG,
      teamId: "T1",
      channelId: "C1",
      ts: "3.3",
    },
    db,
  );
  await startInvestigations(
    { projectId: PROJECT, incidentIds: [third.incidentId], routineRunId: RUN, threadId: RULE },
    NOW,
    db,
  );
  await finishInvestigations(RULE, { status: "done", summary: "Once more.", cards: [] }, NOW, db);
  assert.equal(await claimReply(third.incidentId, CHANNEL, NOW, db), true);
  assert.deepEqual(await repliesDue(new Date(NOW.getTime() + 60_000), [PROJECT], db), []);
  assert.equal((await repliesDue(new Date(NOW.getTime() + 10 * 60_000), [PROJECT], db)).length, 1);
});

test("an incident without a run's finding, or a failed one, has no reply", async () => {
  const { incidentId, eventId } = await fire(NOW);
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
  await startInvestigations(
    { projectId: PROJECT, incidentIds: [incidentId], routineRunId: RUN, threadId: THREAD },
    NOW,
    db,
  );
  await finishInvestigations(THREAD, { status: "failed", error: "Stopped.", cards: [] }, NOW, db);
  assert.deepEqual(await repliesDue(NOW, [PROJECT], db), []);
});

/** A fire of the rule at `at`: its event and its open incident. */
async function fire(at: Date): Promise<{ incidentId: string; eventId: string }> {
  // One open incident per rule: the earlier ones are resolved.
  await client.query(
    `update alert_incidents set resolved_at = $1, resolution = 'recovered' where resolved_at is null`,
    [at],
  );
  const {
    rows: [event],
  } = await client.query<{ id: string }>(
    `insert into alert_events (rule_id, from_state, to_state, value, operator, threshold, window_minutes, at, notice, delivery)
     values ($1, 'ok', 'alerting', 0.7, 'above', 0.5, 5, $2, 'fire', 'sent') returning id`,
    [RULE, at],
  );
  const {
    rows: [incident],
  } = await client.query<{ id: string }>(
    `insert into alert_incidents (project_id, rule_id, rule_name, query, operator, threshold, window_minutes,
       opened_at, fire_value, peak_value, peak_at, fire_event_id)
     values ($1, $2, 'Errors', '{}', 'above', 0.5, 5, $3, 0.7, 0.7, $3, $4) returning id`,
    [PROJECT, RULE, at, event.id],
  );
  return { incidentId: incident.id, eventId: event.id };
}
