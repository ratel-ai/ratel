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
    /** Slack refuses each post with this code. */
    postCode?: string;
    /** The agent refuses each message with these words. */
    sendError?: string;
  } = {},
) {
  const { signed = true, on = true, linked = true, postCode, sendError } = options;
  const logs: Array<{ event: string; fields: Record<string, unknown> }> = [];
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
      if (sendError) return { ok: false, error: sendError };
      return {
        ok: true,
        threadId: input.threadId ?? `thread-${++threads}`,
        messageId: "m",
        started: true,
      };
    },
    post: async (target, message) => {
      posted.push({ target, message });
      return postCode ? { ok: false, code: postCode } : { ok: true };
    },
    later: (job) => {
      work.push(job);
    },
    log: (fields, event) => {
      logs.push({ event, fields });
    },
  };
  const drain = async () => {
    for (const job of work.splice(0)) await job();
  };
  return { deps, posted, sent, dms, logs, drain };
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

test("a connect prompt that Slack refuses is logged with Slack's code, and nothing else", async () => {
  for (const code of ["channel_not_found", "not_in_channel", "missing_scope", "invalid_auth"]) {
    const { deps, logs, drain } = setup({ linked: false, postCode: code });
    assert.equal((await handleSlackEvent(dmEvent(), new Headers(), deps)).status, 200);
    await drain();
    assert.deepEqual(logs, [
      { event: "agent_slack_dm_post_failed", fields: { kind: "connect_prompt", code } },
    ]);
  }
});

test("an error that Slack refuses to post, and a refused answer, are logged with Slack's code", async () => {
  const { deps, logs, dms, drain } = setup({ postCode: "invalid_auth", sendError: "No project." });
  assert.equal((await handleSlackEvent(dmEvent(), new Headers(), deps)).status, 200);
  await drain();
  assert.deepEqual(logs, [
    { event: "agent_slack_dm_post_failed", fields: { kind: "error", code: "invalid_auth" } },
  ]);

  logs.length = 0;
  assert.equal(dms.has("ext_ada"), true);
  assert.equal(await postToUserDm("ext_ada", "The answer", deps), false);
  assert.deepEqual(logs, [
    { event: "agent_slack_dm_post_failed", fields: { kind: "answer", code: "invalid_auth" } },
  ]);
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

test("a signed event that is not a person's DM runs nothing, and the log says why", async () => {
  const im = { event_type: "message", channel_type: "im" };
  const cases: Array<[string, Record<string, unknown>]> = [
    [dmEvent({ bot_id: "B1" }), { reason: "bot_message", ...im }],
    [
      dmEvent({ subtype: "message_changed" }),
      { reason: "subtype", ...im, subtype: "message_changed" },
    ],
    [
      dmEvent({ channel_type: "channel" }),
      { reason: "not_im", event_type: "message", channel_type: "channel" },
    ],
    [dmEvent({ type: "app_mention" }), { reason: "not_message", event_type: "app_mention" }],
    [dmEvent({ text: "  " }), { reason: "no_text", ...im }],
    [dmEvent({ user: undefined }), { reason: "no_user", ...im }],
    [dmEvent({ channel: undefined }), { reason: "no_channel", ...im }],
    [JSON.stringify({ type: "app_rate_limited", team_id: "T1" }), { reason: "not_event_callback" }],
    [JSON.stringify({ type: "event_callback", team_id: "T1" }), { reason: "no_event" }],
  ];
  for (const [body, fields] of cases) {
    const { deps, sent, posted, logs, drain } = setup();
    assert.equal((await handleSlackEvent(body, new Headers(), deps)).status, 200);
    await drain();
    assert.equal(sent.length + posted.length, 0);
    assert.deepEqual(logs, [{ event: "agent_slack_event_dropped", fields }]);
  }
});

test("a dropped event's log never repeats the person's words or a value Slack did not name", async () => {
  const { deps, logs } = setup();
  const body = dmEvent({
    text: "the secret plan",
    subtype: "Not A Subtype <script>",
  });
  await handleSlackEvent(body, new Headers(), deps);
  assert.equal(logs.length, 1);
  assert.equal(logs[0]?.fields.subtype, "other");
  assert.doesNotMatch(JSON.stringify(logs), /secret plan|U1|D123|script/);
});

test("Slack's retry of an event that was refused the first time is answered: nothing ran then", async () => {
  const { deps, sent, logs, drain } = setup();
  const headers = new Headers({ "x-slack-retry-num": "2", "x-slack-retry-reason": "http_error" });
  assert.equal((await handleSlackEvent(dmEvent(), headers, deps)).status, 200);
  await drain();
  assert.deepEqual(sent[0]?.input, { text: "which project had errors today?" });
  assert.deepEqual(logs, []);
});

test("Slack's retry of an event that may have arrived runs nothing, and the log says so", async () => {
  for (const reason of ["http_timeout", null]) {
    const { deps, sent, logs, drain } = setup();
    const headers = new Headers({ "x-slack-retry-num": "1" });
    if (reason) headers.set("x-slack-retry-reason", reason);
    assert.equal((await handleSlackEvent(dmEvent(), headers, deps)).status, 200);
    await drain();
    assert.equal(sent.length, 0);
    assert.deepEqual(logs, [
      {
        event: "agent_slack_event_dropped",
        fields: { reason: "retry", retry_reason: reason ?? "none" },
      },
    ]);
  }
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
