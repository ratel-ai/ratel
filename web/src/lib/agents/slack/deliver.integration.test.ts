import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  type CardStore,
  createDrizzleCardStore,
  type FindingInput,
} from "@/lib/agents/cards/store";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { sealSecret } from "@/lib/platform/secret-box";
import { slackCaller } from "@/lib/views/slack/api";
import type { SealedSlackConnection } from "@/lib/views/slack/store";
import { fakeSlack } from "@/lib/views/slack/test-support";
import { type SyncDeps, syncCardToSlack, withSlackSync } from "./deliver";
import { CARD_ACTION_IDS } from "./message";
import { createDrizzleSlackCardStore, type SlackCardStore } from "./store";

const KEY = "k".repeat(64);
const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const THREAD = "44444444-4444-4444-8444-444444444444";
const TOKEN = "xoxb-test";
const limits = { dailyCap: 20, minSeverity: "low" as const, dayStart: new Date(0) };

let client: PGlite;
let cards: CardStore;
let slackCards: SlackCardStore;
let slack: Awaited<ReturnType<typeof fakeSlack>>;
let connection: SealedSlackConnection | null;
let logged: string[];

const finding = (over: Partial<FindingInput> = {}): FindingInput => ({
  projectId: PROJECT,
  organizationId: ORG,
  threadId: THREAD,
  runJobId: null,
  kind: "proposal",
  severity: "medium",
  title: "Add a scorer for refunds",
  summary: "Refund answers are not scored.",
  evidence: [],
  action: { operationId: "change_scorer", params: { name: "refunds" } },
  ...over,
});

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
    insert into agent_threads (id, project_id, organization_id, title) values ('${THREAD}', '${PROJECT}', '${ORG}', 'Scorers');
  `);
  const db = drizzle(client) as unknown as ReturnType<typeof getDb>;
  slackCards = createDrizzleSlackCardStore(db);
  cards = withSlackSync(createDrizzleCardStore(db), (card) => syncCardToSlack(card, deps()));
  slack = await fakeSlack();
});

beforeEach(async () => {
  await client.exec("delete from agent_cards; delete from agent_slack_channels");
  await slackCards.setChannel({
    projectId: PROJECT,
    organizationId: ORG,
    channel: { channelId: "C0000001", channelName: "agent" },
    actor: "ext-admin",
  });
  logged = [];
  connection = {
    organizationId: ORG,
    teamId: "T1",
    teamName: "Acme",
    lost: false,
    sealedToken: sealSecret(TOKEN, `slack_connections:${ORG}`, KEY),
    scopes: null,
  };
  slack.received = [];
  slack.json({ ok: true, ts: "1700000000.000100" });
});

after(async () => {
  slack.close();
  await client.close();
});

test("a new card is posted once to the project's channel, with its buttons", async () => {
  const created = await cards.recordFinding(finding({ dedupeKey: "scorer:refunds" }), limits);
  assert.equal(created.outcome, "created");
  assert.equal(slack.received.length, 1);
  const [post] = slack.received;
  assert.equal(post?.path, "/api/chat.postMessage");
  assert.equal(post?.authorization, `Bearer ${TOKEN}`);
  assert.equal(post?.params.channel, "C0000001");
  const blocks = JSON.parse(post?.params.blocks ?? "[]") as {
    type: string;
    elements?: { action_id: string }[];
  }[];
  const actions = blocks
    .find((block) => block.type === "actions")
    ?.elements?.map((e) => e.action_id);
  assert.deepEqual(actions, [
    CARD_ACTION_IDS.accept,
    CARD_ACTION_IDS.reject,
    CARD_ACTION_IDS.skip,
    CARD_ACTION_IDS.defer,
    CARD_ACTION_IDS.open,
  ]);
  assert.ok(created.outcome === "created");
  assert.deepEqual(await slackCards.message(created.card.id), {
    teamId: "T1",
    channelId: "C0000001",
    ts: "1700000000.000100",
  });

  // The same finding again updates the card, and its message in place: no second post.
  await cards.recordFinding(finding({ dedupeKey: "scorer:refunds", summary: "Still." }), limits);
  assert.deepEqual(
    slack.received.map(({ path }) => path),
    ["/api/chat.postMessage", "/api/chat.update"],
  );
  assert.equal(slack.received[1]?.params.ts, "1700000000.000100");
});

test("a resolution anywhere updates the message in place with who and how", async () => {
  const created = await cards.recordFinding(finding(), limits);
  assert.ok(created.outcome === "created");
  slack.received = [];
  const resolved = await cards.resolve(PROJECT, created.card.id, {
    type: "reject",
    by: "ext-ada",
    name: "Ada",
    via: "ui",
    at: new Date(),
    feedback: "Not now",
  });
  assert.ok(resolved.ok);
  assert.equal(slack.received.length, 1);
  assert.equal(slack.received[0]?.path, "/api/chat.update");
  assert.match(slack.received[0]?.params.blocks ?? "", /Rejected by Ada in the console/);
});

test("an expired card updates its message in place", async () => {
  const created = await cards.recordFinding(finding(), limits);
  assert.ok(created.outcome === "created");
  slack.received = [];
  const expired = await cards.expire(PROJECT, created.card.id);
  assert.ok(expired.ok);
  assert.equal(slack.received.length, 1);
  assert.equal(slack.received[0]?.path, "/api/chat.update");
  assert.match(slack.received[0]?.params.blocks ?? "", /not true any more/);
});

test("nothing is posted without a channel or a connection", async () => {
  const live = connection;
  connection = live ? { ...live, lost: true } : null;
  await cards.recordFinding(finding({ dedupeKey: "b" }), limits);
  connection = null;
  await cards.recordFinding(finding({ dedupeKey: "c" }), limits);
  connection = live;
  await slackCards.clearChannel(PROJECT);
  await cards.recordFinding(finding({ dedupeKey: "d" }), limits);
  assert.equal(slack.received.length, 0);
});

test("a private card is never posted, nor updated when it changes", async () => {
  const created = await cards.recordFinding(
    finding({ dedupeKey: "private", privateTo: "user_1" }),
    limits,
  );
  assert.ok(created.outcome === "created");
  await cards.resolve(PROJECT, created.card.id, {
    type: "reject",
    by: "user_1",
    name: "Ana",
    via: "ui",
    at: new Date(),
  });
  assert.equal(slack.received.length, 0);
  assert.equal(await slackCards.message(created.card.id), null);
});

test("a failed post gives the claim back and the card stands", async () => {
  slack.json({ ok: false, error: "not_in_channel" });
  const created = await cards.recordFinding(finding(), limits);
  assert.equal(created.outcome, "created");
  assert.ok(created.outcome === "created");
  assert.equal(await slackCards.message(created.card.id), null);
  assert.deepEqual(logged, ["agent_card_slack_post_failed"]);

  // Two syncs at once post one message.
  slack.json({ ok: true, ts: "2.0" });
  slack.received = [];
  const outcomes = await Promise.all([
    syncCardToSlack(created.card, deps()),
    syncCardToSlack(created.card, deps()),
  ]);
  assert.deepEqual(outcomes.sort(), ["posted", "skipped"]);
  assert.equal(slack.received.length, 1);
});

function deps(): SyncDeps {
  return {
    store: slackCards,
    workspace: {
      connection: async () => connection,
      markLost: async () => {},
      call: slackCaller(slack.url, 500),
      key: KEY,
    },
    origin: "https://ratel.test",
    log: (_fields, event) => {
      logged.push(event);
    },
  };
}
