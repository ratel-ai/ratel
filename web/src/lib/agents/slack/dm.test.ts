import assert from "node:assert/strict";
import { test } from "node:test";
import type { UserAgentCaller } from "@/lib/agents/user-agent/actions";
import type { SlackMessage } from "@/lib/views/slack/channels";
import {
  handleSlackEvent,
  postToUserDm,
  type SlackDmDeps,
  type SlackTarget,
  type UserSlackDm,
} from "./dm";

const ORG = "22222222-2222-4222-8222-222222222222";
const MEMBERSHIP = {
  organizationId: ORG,
  role: "member",
  organization: { id: ORG, slug: "acme", effectivePlan: "pro" },
};

function dmEvent(over: Record<string, unknown> = {}) {
  return JSON.stringify({
    type: "event_callback",
    team_id: "T1",
    event: {
      type: "message",
      channel_type: "im",
      channel: "D123",
      user: "U1",
      text: "which project had errors today?",
      ...over,
    },
  });
}

function setup(options: { signed?: boolean; on?: boolean; linked?: boolean } = {}) {
  const { signed = true, on = true, linked = true } = options;
  const posted: Array<{ target: SlackTarget; message: SlackMessage }> = [];
  const sent: Array<{ input: { text: string; threadId?: string }; caller: UserAgentCaller }> = [];
  const dms = new Map<string, UserSlackDm>();
  const work: Array<() => Promise<void>> = [];
  let threads = 0;
  const deps: SlackDmDeps = {
    verify: async () =>
      signed ? { ok: true, teamId: "T1", organizationIds: [ORG] } : { ok: false, status: 401 },
    enabled: async () => on,
    actor: async () =>
      linked
        ? { linked: true, userId: "ext_ada", userName: "Ada" }
        : { linked: false, prompt: { text: "Connect first.", url: "https://ratel.test/link" } },
    dms: {
      get: async (userId) => dms.get(userId) ?? null,
      save: async (dm) => {
        dms.set(dm.userId, dm);
      },
    },
    memberships: async () => [MEMBERSHIP],
    send: async (input, caller) => {
      sent.push({ input, caller });
      return {
        ok: true,
        threadId: input.threadId ?? `thread-${++threads}`,
        messageId: "m",
        started: true,
      };
    },
    post: async (target, message) => {
      posted.push({ target, message });
      return { ok: true };
    },
    later: (job) => {
      work.push(job);
    },
    log: () => {},
  };
  const drain = async () => {
    for (const job of work.splice(0)) await job();
  };
  return { deps, posted, sent, dms, drain };
}

test("Slack's URL check is answered with its challenge, and nothing else runs", async () => {
  const { deps, sent } = setup({ signed: false });
  const answer = await handleSlackEvent(
    JSON.stringify({ type: "url_verification", challenge: "abc" }),
    new Headers(),
    deps,
  );
  assert.deepEqual(answer, { status: 200, body: { challenge: "abc" } });
  assert.equal(sent.length, 0);
});

test("an unsigned event is refused, and nothing runs", async () => {
  const { deps, sent, drain } = setup({ signed: false });
  assert.equal((await handleSlackEvent(dmEvent(), new Headers(), deps)).status, 401);
  await drain();
  assert.equal(sent.length, 0);
});

test("with the flag off, the endpoint refuses", async () => {
  const { deps, sent, posted, drain } = setup({ on: false });
  assert.equal((await handleSlackEvent(dmEvent(), new Headers(), deps)).status, 403);
  await drain();
  assert.equal(sent.length + posted.length, 0);
});

test("an unlinked Slack user gets the connect prompt in the DM, and the agent does not run", async () => {
  const { deps, sent, posted, drain } = setup({ linked: false });
  assert.equal((await handleSlackEvent(dmEvent(), new Headers(), deps)).status, 200);
  await drain();
  assert.equal(sent.length, 0);
  assert.equal(posted.length, 1);
  assert.equal(posted[0]?.target.channelId, "D123");
  assert.equal(posted[0]?.message.text, "Connect first.");
});

test("a linked user's DM goes to their own agent, and the next DM continues its thread", async () => {
  const { deps, sent, dms, drain } = setup();
  assert.equal((await handleSlackEvent(dmEvent(), new Headers(), deps)).status, 200);
  await drain();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0]?.input, { text: "which project had errors today?" });
  assert.equal(sent[0]?.caller.userId, "ext_ada");
  assert.deepEqual(sent[0]?.caller.memberships, [MEMBERSHIP]);
  assert.deepEqual(dms.get("ext_ada"), {
    userId: "ext_ada",
    organizationId: ORG,
    teamId: "T1",
    slackUserId: "U1",
    channelId: "D123",
    threadId: "thread-1",
  });

  await handleSlackEvent(dmEvent({ text: "and yesterday?" }), new Headers(), deps);
  await drain();
  assert.deepEqual(sent[1]?.input, { text: "and yesterday?", threadId: "thread-1" });
});

test("the bot's own messages, edits, channel messages and Slack's retries run nothing", async () => {
  const { deps, sent, drain } = setup();
  for (const body of [
    dmEvent({ bot_id: "B1" }),
    dmEvent({ subtype: "message_changed" }),
    dmEvent({ channel_type: "channel" }),
  ]) {
    assert.equal((await handleSlackEvent(body, new Headers(), deps)).status, 200);
  }
  await handleSlackEvent(dmEvent(), new Headers({ "x-slack-retry-num": "1" }), deps);
  await drain();
  assert.equal(sent.length, 0);
});

test("a result is posted in the user's DM as data, and a user without a DM gets nothing", async () => {
  const { deps, posted, dms } = setup();
  dms.set("ext_ada", {
    userId: "ext_ada",
    organizationId: ORG,
    teamId: "T1",
    slackUserId: "U1",
    channelId: "D123",
    threadId: null,
  });
  assert.equal(await postToUserDm("ext_ada", "Errors <!channel> & more", deps), true);
  assert.equal(posted[0]?.target.channelId, "D123");
  assert.equal(posted[0]?.message.text, "Errors &lt;!channel&gt; &amp; more");
  assert.equal(await postToUserDm("ext_bob", "hi", deps), false);
});
