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
const OTHER_ORG = "66666666-6666-4666-8666-666666666666";
const MEMBERSHIP = {
  organizationId: ORG,
  role: "member",
  organization: { id: ORG, slug: "acme", effectivePlan: "pro" },
};
const OTHER_MEMBERSHIP = {
  organizationId: OTHER_ORG,
  role: "admin",
  organization: { id: OTHER_ORG, slug: "globex", effectivePlan: "pro" },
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

function setup(
  options: {
    signed?: boolean;
    on?: boolean;
    linked?: boolean;
    memberships?: (typeof MEMBERSHIP)[];
    /** The stored links: team and Slack user of each linked Ratel user. */
    links?: Array<{ organizationId: string; teamId: string; slackUserId: string }>;
  } = {},
) {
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
    actor: async (who) =>
      linked &&
      (options.links ?? [{ organizationId: ORG, teamId: "T1", slackUserId: "U1" }]).some(
        (link) =>
          link.organizationId === who.organizationId &&
          link.teamId === who.teamId &&
          link.slackUserId === who.slackUserId,
      )
        ? { linked: true, userId: "ext_ada", userName: "Ada" }
        : { linked: false, prompt: { text: "Connect first.", url: "https://ratel.test/link" } },
    dms: {
      get: async (userId) => dms.get(userId) ?? null,
      save: async (dm) => {
        dms.set(dm.userId, dm);
      },
    },
    memberships: async () => options.memberships ?? [MEMBERSHIP],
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

test("a DM's run reaches only the organization of the workspace it came from", async () => {
  const { deps, sent, drain } = setup({ memberships: [OTHER_MEMBERSHIP, MEMBERSHIP] });
  await handleSlackEvent(dmEvent(), new Headers(), deps);
  await drain();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0]?.caller.memberships, [MEMBERSHIP], "not the other organization");
  assert.equal(sent[0]?.caller.reachOrganizationId, ORG);
});

test("a DM from a user no longer in the workspace's organization runs nothing", async () => {
  const { deps, sent, posted, drain } = setup({ memberships: [OTHER_MEMBERSHIP] });
  await handleSlackEvent(dmEvent(), new Headers(), deps);
  await drain();
  assert.equal(sent.length, 0);
  assert.match(posted[0]?.message.text ?? "", /not on in this workspace/);
});

test("an event whose team or user does not match the stored link runs nothing", async () => {
  for (const event of [
    dmEvent({ user: "U-SOMEONE-ELSE" }),
    JSON.stringify({ ...JSON.parse(dmEvent()), team_id: "T-OTHER" }),
  ]) {
    const { deps, sent, drain } = setup({
      links: [{ organizationId: ORG, teamId: "T1", slackUserId: "U1" }],
    });
    // The signature proves the team: a body that names another team is checked as that team's.
    deps.verify = async (_body, _headers) =>
      event.includes("T-OTHER")
        ? { ok: true, teamId: "T-OTHER", organizationIds: [ORG] }
        : { ok: true, teamId: "T1", organizationIds: [ORG] };
    assert.equal((await handleSlackEvent(event, new Headers(), deps)).status, 200);
    await drain();
    assert.equal(sent.length, 0, event);
  }
  const unsigned = setup({ signed: false });
  assert.equal((await handleSlackEvent(dmEvent(), new Headers(), unsigned.deps)).status, 401);
});
