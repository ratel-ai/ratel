import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { sealSecret } from "@/lib/platform/secret-box";
import { slackCaller, slackUploader } from "./api";
import { SLACK_BOT_SCOPES, SLACK_DM_SCOPES, SLACK_FILE_SCOPES } from "./app";
import {
  channelAccess,
  directMessageTarget,
  listChannels,
  openView,
  postToChannel,
  postToUser,
  replyInThread,
  type SlackWorkspaceDeps,
  updateMessage,
  uploadToChannel,
} from "./channels";
import { disconnectSlack } from "./connection-actions";
import { isChannelError, isLostConnection, slackErrorText } from "./errors";
import { installNotice } from "./notice";
import type { SealedSlackConnection } from "./store";
import { fakeSlack } from "./test-support";

const KEY = "k".repeat(64);
const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const TOKEN = "xoxb-s3cret";
const CONNECTION: SealedSlackConnection = {
  organizationId: ORG,
  teamId: "T1",
  teamName: "Acme",
  lost: false,
  sealedToken: sealSecret(TOKEN, `slack_connections:${ORG}`, KEY),
  scopes: [...SLACK_BOT_SCOPES, ...SLACK_DM_SCOPES, ...SLACK_FILE_SCOPES],
};
const EMAIL = "ana@acme.example";
const TARGET = { organizationId: ORG, teamId: "T1", channelId: "C0000001" };
const FILE = {
  filename: "alert.png",
  bytes: new Uint8Array([1, 2, 3, 4]),
  title: "Error rate",
  altText: "A chart",
};
const INVITE = "This app is not in the channel: invite it with /invite.";

let slack: Awaited<ReturnType<typeof fakeSlack>>;
let lost = 0;

before(async () => {
  slack = await fakeSlack();
});
beforeEach(() => {
  slack.received = [];
  slack.uploads = [];
  slack.uploadStatus = 200;
  lost = 0;
});
after(() => slack.close());

test("a message is posted with the bot token", async () => {
  slack.json({ ok: true, ts: "1700000000.000100" });
  assert.deepEqual(await postToChannel(TARGET, { text: "hi & *bye*" }, deps()), {
    ok: true,
    ts: "1700000000.000100",
  });
  assert.deepEqual(slack.received, [
    {
      path: "/api/chat.postMessage",
      authorization: `Bearer ${TOKEN}`,
      params: { channel: "C0000001", text: "hi & *bye*", unfurl_links: "false" },
    },
  ]);
});

test("a reply goes in the thread of a message, with its ts", async () => {
  slack.json({ ok: true, ts: "1700000000.000200" });
  assert.deepEqual(
    await replyInThread({ ...TARGET, threadTs: "1700000000.000100" }, { text: "found it" }, deps()),
    { ok: true, ts: "1700000000.000200" },
  );
  assert.deepEqual(slack.received, [
    {
      path: "/api/chat.postMessage",
      authorization: `Bearer ${TOKEN}`,
      params: {
        channel: "C0000001",
        thread_ts: "1700000000.000100",
        text: "found it",
        unfurl_links: "false",
      },
    },
  ]);
  slack.json({ ok: false, error: "thread_not_found" });
  assert.deepEqual(
    await replyInThread({ ...TARGET, threadTs: "1.1" }, { text: "found it" }, deps()),
    { ok: false, code: "thread_not_found" },
  );
});

test("blocks go as JSON; a message is updated in place and a modal opens", async () => {
  slack.json({ ok: true });
  const blocks = [{ type: "section", text: { type: "mrkdwn", text: "hi" } }];
  assert.deepEqual(await postToChannel(TARGET, { text: "hi", blocks }, deps()), {
    ok: true,
    ts: null,
  });
  assert.deepEqual(await updateMessage({ ...TARGET, ts: "1.2" }, { text: "bye", blocks }, deps()), {
    ok: true,
  });
  assert.deepEqual(await openView(TARGET, "trigger-1", { type: "modal" }, deps()), { ok: true });
  assert.deepEqual(
    slack.received.map(({ path, params }) => [path, params]),
    [
      [
        "/api/chat.postMessage",
        { channel: "C0000001", unfurl_links: "false", text: "hi", blocks: JSON.stringify(blocks) },
      ],
      [
        "/api/chat.update",
        { channel: "C0000001", ts: "1.2", text: "bye", blocks: JSON.stringify(blocks) },
      ],
      ["/api/views.open", { trigger_id: "trigger-1", view: '{"type":"modal"}' }],
    ],
  );
});

test("each error of Slack reads as what to do, and only a refused token loses the connection", async () => {
  const cases: [string, string, "channel" | "lost" | null][] = [
    ["not_in_channel", INVITE, "channel"],
    ["channel_not_found", INVITE, "channel"],
    ["is_archived", "The channel is archived.", "channel"],
    ["invalid_auth", "Slack is disconnected: connect again.", "lost"],
    ["token_revoked", "Slack is disconnected: connect again.", "lost"],
    ["account_inactive", "Slack is disconnected: connect again.", "lost"],
    ["ratelimited", "Slack gets too many requests. Try again in a minute.", null],
    ["fatal_error", "Slack answered fatal_error.", null],
  ];
  for (const [code, text, about] of cases) {
    lost = 0;
    slack.json({ ok: false, error: code });
    assert.deepEqual(await postToChannel(TARGET, { text: "hi" }, deps()), { ok: false, code });
    assert.equal(slackErrorText(code), text);
    assert.equal(isChannelError(code), about === "channel", code);
    assert.equal(isLostConnection(code), about === "lost", code);
    assert.equal(lost, about === "lost" ? 1 : 0, code);
  }
});

test("a timeout, a dead host, a redirect and an answer that is not Slack's are failures", async () => {
  const answers: [typeof slack.answer, string][] = [
    [() => {}, "timeout"],
    [(_, response) => response.destroy(), "unreachable"],
    [(_, response) => response.writeHead(302, { location: `${slack.url}/x` }).end(), "bad_answer"],
    [(_, response) => response.writeHead(500).end(`<html>${TOKEN}</html>`), "bad_answer"],
    [(_, response) => response.end(JSON.stringify({ ok: false, error: TOKEN })), "bad_answer"],
  ];
  for (const [answer, code] of answers) {
    slack.received = [];
    slack.answer = answer;
    assert.deepEqual(await postToChannel(TARGET, { text: "hi" }, deps()), { ok: false, code });
    assert.equal(slack.received.length, 1);
  }
});

test("without a workspace, with another one or with another key nobody is called", async () => {
  const post = (over: Partial<SlackWorkspaceDeps>) =>
    postToChannel(TARGET, { text: "hi" }, { ...deps(), ...over });
  assert.deepEqual(await post({ connection: async () => null }), {
    ok: false,
    code: "not_connected",
  });
  assert.deepEqual(await post({ connection: async () => ({ ...CONNECTION, teamId: "T2" }) }), {
    ok: false,
    code: "other_workspace",
  });
  assert.deepEqual(await post({ key: "z".repeat(64) }), { ok: false, code: "invalid_auth" });
  assert.deepEqual(slack.received, []);
});

test("the channel list is read page by page, and a break keeps what was read", async () => {
  const pages = (second: unknown) => {
    slack.answer = ({ params }, response) => {
      response.end(
        JSON.stringify(
          params.cursor === "next"
            ? second
            : {
                ok: true,
                channels: [
                  { id: "C0000002", name: "ops", is_private: false },
                  { id: 7, name: "odd" },
                ],
                response_metadata: { next_cursor: "next" },
              },
        ),
      );
    };
  };
  pages({ ok: true, channels: [{ id: "G0000001", name: "alerts", is_private: true }] });
  assert.deepEqual(await listChannels(ORG, deps()), {
    ok: true,
    partial: false,
    channels: [
      { id: "G0000001", name: "alerts", isPrivate: true },
      { id: "C0000002", name: "ops", isPrivate: false },
    ],
  });
  assert.equal(slack.received.length, 2);
  assert.equal(slack.received[0].params.types, "public_channel,private_channel");
  pages({ ok: false, error: "ratelimited" });
  const broken = await listChannels(ORG, deps());
  assert.ok(broken.ok && broken.partial && broken.channels.length === 1);
  slack.json({ ok: false, error: "missing_scope" });
  assert.deepEqual(await listChannels(ORG, deps()), { ok: false, code: "missing_scope" });
});

test("access: a public channel is open, a private, shared or archived one may not be", async () => {
  const cases: [Record<string, unknown>, string | null][] = [
    [{}, null],
    [{ is_private: true, is_member: true }, null],
    [{ is_ext_shared: true, is_member: true }, null],
    [{ is_private: true }, "not_in_channel"],
    [{ is_ext_shared: true }, "not_in_channel"],
    [{ is_archived: true, is_member: true }, "is_archived"],
  ];
  for (const [channel, code] of cases) {
    slack.json({ ok: true, channel: { id: "C0000001", name: "ops", ...channel } });
    const access = await channelAccess(ORG, "C0000001", deps());
    assert.deepEqual(access, {
      teamId: "T1",
      name: "ops",
      ...(code ? { ok: false, code } : { ok: true }),
    });
  }
  slack.json({ ok: false, error: "channel_not_found" });
  assert.deepEqual(await channelAccess(ORG, "C0000001", deps()), {
    ok: false,
    code: "channel_not_found",
    teamId: "T1",
  });
});

test("a direct message target is the Slack user of the email", async () => {
  slack.json({ ok: true, user: { id: "U0000042", profile: { email: EMAIL } } });
  const target = await directMessageTarget(ORG, EMAIL, deps());
  assert.deepEqual(target, { ok: true, userId: "U0000042" });
  assert.deepEqual(slack.received, [
    {
      path: "/api/users.lookupByEmail",
      authorization: `Bearer ${TOKEN}`,
      params: { email: EMAIL },
    },
  ]);
});

test("a direct message target: no_scope for an old connection, not_found outside the workspace, no_connection without one", async () => {
  const old = { ...deps(), connection: async () => ({ ...CONNECTION, scopes: null }) };
  assert.deepEqual(await directMessageTarget(ORG, EMAIL, old), { ok: false, reason: "no_scope" });
  const fewer = {
    ...deps(),
    connection: async () => ({ ...CONNECTION, scopes: [...SLACK_BOT_SCOPES] }),
  };
  assert.deepEqual(await directMessageTarget(ORG, EMAIL, fewer), {
    ok: false,
    reason: "no_scope",
  });
  assert.deepEqual(slack.received, []);

  slack.json({ ok: false, error: "users_not_found" });
  const missing = await directMessageTarget(ORG, "nobody@acme.example", deps());
  assert.deepEqual(missing, { ok: false, reason: "not_found" });
  slack.json({ ok: false, error: "missing_scope" });
  assert.deepEqual(await directMessageTarget(ORG, EMAIL, deps()), {
    ok: false,
    reason: "no_scope",
  });
  slack.json({ ok: false, error: "token_revoked" });
  assert.deepEqual(await directMessageTarget(ORG, EMAIL, deps()), {
    ok: false,
    reason: "no_connection",
  });
  assert.equal(lost, 1);
  const none = { ...deps(), connection: async () => null };
  assert.deepEqual(await directMessageTarget(ORG, EMAIL, none), {
    ok: false,
    reason: "no_connection",
  });
  const gone = { ...deps(), connection: async () => ({ ...CONNECTION, lost: true }) };
  assert.deepEqual(await directMessageTarget(ORG, EMAIL, gone), {
    ok: false,
    reason: "no_connection",
  });
  slack.json({ ok: false, error: "ratelimited" });
  assert.deepEqual(await directMessageTarget(ORG, EMAIL, deps()), {
    ok: false,
    reason: "slack_error",
    code: "ratelimited",
  });
});

test("a direct message is posted to the user id with the bot token", async () => {
  slack.json({ ok: true });
  const target = { organizationId: ORG, teamId: "T1", userId: "U0000042" };
  assert.deepEqual(await postToUser(target, { text: "Built" }, deps()), { ok: true });
  assert.deepEqual(slack.received, [
    {
      path: "/api/chat.postMessage",
      authorization: `Bearer ${TOKEN}`,
      params: { channel: "U0000042", text: "Built", unfurl_links: "false" },
    },
  ]);
  slack.received = [];
  assert.deepEqual(await postToUser({ ...target, userId: "C0000001" }, { text: "x" }, deps()), {
    ok: false,
    code: "bad_user",
  });
  assert.deepEqual(slack.received, []);
});

test("only an admin disconnects", async () => {
  const calls: string[] = [];
  const run = (role: "admin" | "member") =>
    disconnectSlack(PROJECT, {
      getSession: async () => ({ user: { id: "u", externalId: "ext" } }),
      findProjectScope: async (id) => ({ project: { id }, organization: { id: ORG } }),
      isRestricted: async () => false,
      role: async () => role,
      revoke: async (id) => calls.push(`revoke ${id}`),
      remove: async (id) => calls.push(`remove ${id}`) > 0,
      observe: async () => {},
    });
  assert.equal((await run("member")).ok, false);
  assert.deepEqual(calls, []);
  assert.deepEqual(await run("admin"), { ok: true });
  assert.deepEqual(calls, [`revoke ${ORG}`, `remove ${ORG}`]);
});

test("a file goes to the channel by Slack's upload flow: an upload URL, the bytes, then the share", async () => {
  slack.answer = uploadAnswers({ is_member: true });
  assert.deepEqual(await uploadToChannel(TARGET, FILE, deps()), { ok: true });
  assert.deepEqual(
    slack.received.map(({ path, authorization, params }) => [path, authorization, params]),
    [
      ["/api/conversations.info", `Bearer ${TOKEN}`, { channel: "C0000001" }],
      [
        "/api/files.getUploadURLExternal",
        `Bearer ${TOKEN}`,
        { filename: "alert.png", length: "4", alt_txt: "A chart" },
      ],
      [
        "/api/files.completeUploadExternal",
        `Bearer ${TOKEN}`,
        {
          files: JSON.stringify([{ id: "F0000001", title: "Error rate" }]),
          channel_id: "C0000001",
        },
      ],
    ],
  );
  // The upload URL is the permission: the token never goes there.
  assert.deepEqual(slack.uploads, [
    { path: "/upload/v1/abc", authorization: "", type: "image/png", bytes: [1, 2, 3, 4] },
  ]);
});

test("a file: the app joins a public channel it is not in; a private one, or no channels:join, gets nothing", async () => {
  slack.answer = uploadAnswers({ is_member: false, is_private: false });
  assert.deepEqual(await uploadToChannel(TARGET, FILE, deps()), { ok: true });
  assert.deepEqual(slack.received.map(({ path }) => path).slice(0, 2), [
    "/api/conversations.info",
    "/api/conversations.join",
  ]);
  assert.equal(slack.uploads.length, 1);
  slack.received = [];
  slack.uploads = [];
  const noJoin = {
    ...deps(),
    connection: async () => ({ ...CONNECTION, scopes: [...SLACK_BOT_SCOPES, "files:write"] }),
  };
  assert.deepEqual(await uploadToChannel(TARGET, FILE, noJoin), {
    ok: false,
    code: "not_in_channel",
  });
  slack.answer = uploadAnswers({ is_member: false, is_private: true });
  assert.deepEqual(await uploadToChannel(TARGET, FILE, deps()), {
    ok: false,
    code: "not_in_channel",
  });
  assert.deepEqual(
    slack.received.map(({ path }) => path),
    ["/api/conversations.info", "/api/conversations.info"],
  );
  assert.deepEqual(slack.uploads, []);
});

test("a file: missing_scope without files:write; a failed upload shares nothing", async () => {
  const without = (scopes: string[] | null) => ({
    ...deps(),
    connection: async () => ({ ...CONNECTION, scopes }),
  });
  assert.deepEqual(await uploadToChannel(TARGET, FILE, without([...SLACK_BOT_SCOPES])), {
    ok: false,
    code: "missing_scope",
  });
  assert.deepEqual(await uploadToChannel(TARGET, FILE, without(null)), {
    ok: false,
    code: "missing_scope",
  });
  assert.deepEqual(slack.received, []);
  slack.answer = uploadAnswers({ is_member: true }, { ok: false, error: "missing_scope" });
  assert.deepEqual(await uploadToChannel(TARGET, FILE, deps()), {
    ok: false,
    code: "missing_scope",
  });
  slack.answer = uploadAnswers({ is_member: true });
  slack.uploadStatus = 500;
  assert.deepEqual(await uploadToChannel(TARGET, FILE, deps()), {
    ok: false,
    code: "upload_failed",
  });
  slack.answer = uploadAnswers(
    { is_member: true },
    { ok: true, upload_url: "file:///etc/passwd", file_id: "F0000001" },
  );
  assert.deepEqual(await uploadToChannel(TARGET, FILE, deps()), {
    ok: false,
    code: "bad_answer",
  });
  assert.equal(slack.uploads.length, 1);
  assert.deepEqual(
    slack.received.map(({ path }) => path).filter((path) => path !== "/api/conversations.info"),
    Array(3).fill("/api/files.getUploadURLExternal"),
  );
  assert.equal(lost, 0);
});

test("the page tells only an outcome this module knows", () => {
  assert.deepEqual(installNotice({ slack: "connected" }), {
    ok: true,
    text: "Slack is connected.",
  });
  assert.deepEqual(installNotice({ slack: "failed", reason: "invalid_code" }), {
    ok: false,
    text: "Slack refused the install. (invalid_code)",
  });
  assert.equal(
    installNotice({ slack: "failed", reason: "<b>x" })?.text,
    "Slack refused the install.",
  );
  for (const slackValue of ["toString", "", undefined, ["failed"]])
    assert.equal(installNotice({ slack: slackValue }), null);
});

/** Slack's answers of the upload flow, for a channel as `conversations.info` shows it. */
function uploadAnswers(
  channel: Record<string, boolean>,
  uploadUrl: unknown = { ok: true, upload_url: `${slack.url}/upload/v1/abc`, file_id: "F0000001" },
): typeof slack.answer {
  return ({ path }, response) => {
    const answers: Record<string, unknown> = {
      "/api/conversations.info": { ok: true, channel: { id: "C0000001", ...channel } },
      "/api/files.getUploadURLExternal": uploadUrl,
    };
    response.end(JSON.stringify(answers[path] ?? { ok: true, files: [{ id: "F0000001" }] }));
  };
}

function deps(): SlackWorkspaceDeps {
  return {
    connection: async () => CONNECTION,
    markLost: async () => {
      lost += 1;
    },
    call: slackCaller(slack.url, 2_000),
    upload: slackUploader(slack.url, 2_000),
    key: KEY,
  };
}
