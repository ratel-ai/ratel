import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import type { ChannelAccess } from "@/lib/views/slack/channels";
import { type CardChannelDeps, readCardChannel, setCardChannel } from "./actions";
import { createDrizzleSlackCardStore, type SlackCardStore } from "./store";

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";

let client: PGlite;
let store: SlackCardStore;
let admin: boolean;
let enabled: boolean;
let reach: ChannelAccess;

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
  `);
  store = createDrizzleSlackCardStore(drizzle(client) as unknown as ReturnType<typeof getDb>);
});

beforeEach(async () => {
  await client.exec("delete from agent_slack_channels");
  admin = true;
  enabled = true;
  reach = { ok: true, teamId: "T1", name: "agent-cards" };
});

after(async () => {
  await client.close();
});

test("an admin sets the one channel of the cards, every member reads it, and it clears", async () => {
  assert.deepEqual(await readCardChannel({ projectId: PROJECT }, deps()), {
    ok: true,
    channel: null,
  });
  assert.deepEqual(await setCardChannel({ projectId: PROJECT, channelId: "C0000001" }, deps()), {
    ok: true,
    channel: { channelId: "C0000001", channelName: "agent-cards" },
  });
  admin = false;
  assert.deepEqual(await readCardChannel({ projectId: PROJECT }, deps()), {
    ok: true,
    channel: { channelId: "C0000001", channelName: "agent-cards" },
  });
  admin = true;
  assert.deepEqual(await setCardChannel({ projectId: PROJECT, channelId: null }, deps()), {
    ok: true,
    channel: null,
  });
  assert.equal(await store.channel(PROJECT), null);
});

test("a member, a bad id, a channel the app cannot reach and the flag off are refused", async () => {
  admin = false;
  assert.equal(
    (await setCardChannel({ projectId: PROJECT, channelId: "C0000001" }, deps())).ok,
    false,
  );
  admin = true;
  assert.equal(
    (await setCardChannel({ projectId: PROJECT, channelId: "#general" }, deps())).ok,
    false,
  );
  reach = { ok: false, code: "not_in_channel", teamId: "T1", name: "private" };
  assert.deepEqual(await setCardChannel({ projectId: PROJECT, channelId: "G0000001" }, deps()), {
    ok: false,
    error: "This app is not in the channel: invite it with /invite.",
  });
  reach = { ok: true, teamId: "T1", name: "x" };
  enabled = false;
  assert.equal(
    (await setCardChannel({ projectId: PROJECT, channelId: "C0000001" }, deps())).ok,
    false,
  );
  assert.equal(await store.channel(PROJECT), null);
});

function deps(): CardChannelDeps {
  return {
    getSession: async () => ({ user: { id: "u-ada", externalId: "ext-ada", name: "Ada" } }),
    findProjectScope: async (projectId) =>
      projectId === PROJECT ? { project: { id: PROJECT }, organization: { id: ORG } } : null,
    enabled: async () => enabled,
    isRestricted: async () => false,
    isAdmin: async () => admin,
    store,
    access: async () => reach,
  };
}
