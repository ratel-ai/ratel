import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { sealSecret } from "@/lib/platform/secret-box";
import { slackCaller } from "@/lib/views/slack/api";
import { SLACK_BOT_SCOPES, SLACK_DM_SCOPES } from "@/lib/views/slack/app";
import type { SealedSlackConnection } from "@/lib/views/slack/store";
import { fakeSlack } from "@/lib/views/slack/test-support";
import { type NotifyOptionsDeps, slackNotifyOptions } from "./notify-options";

const KEY = "k".repeat(64);
const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const EMAIL = "ana@acme.example";
const CONNECTION: SealedSlackConnection = {
  organizationId: ORG,
  teamId: "T1",
  teamName: "Acme",
  lost: false,
  sealedToken: sealSecret("xoxb-1", `slack_connections:${ORG}`, KEY),
  scopes: [...SLACK_BOT_SCOPES, ...SLACK_DM_SCOPES],
};

let slack: Awaited<ReturnType<typeof fakeSlack>>;
let connection: SealedSlackConnection | null;

before(async () => {
  slack = await fakeSlack();
});
after(() => slack.close());
beforeEach(() => {
  connection = CONNECTION;
  slack.answer = (request, response) => {
    const body =
      request.path === "/api/users.lookupByEmail"
        ? request.params.email === EMAIL
          ? { ok: true, user: { id: "U0000042" } }
          : { ok: false, error: "users_not_found" }
        : { ok: true, channels: [{ id: "C0000007", name: "builds", is_private: false }] };
    response.end(JSON.stringify(body));
  };
});

function deps(over: Partial<NotifyOptionsDeps> = {}): NotifyOptionsDeps {
  return {
    organizationOf: async () => ORG,
    emailOf: async (_org, userId) => (userId === "user_ana" ? EMAIL : "bob@elsewhere.example"),
    slack: {
      connection: async () => connection,
      markLost: async () => {},
      call: slackCaller(slack.url, 1_000),
      key: KEY,
    },
    ...over,
  };
}

const CHANNELS = [{ id: "C0000007", name: "builds", isPrivate: false }];

test("a DM is available to a person of the workspace, with the channels", async () => {
  assert.deepEqual(await slackNotifyOptions(PROJECT, "user_ana", deps()), {
    connected: true,
    dm: "available",
    channels: CHANNELS,
  });
});

test("a person whose email Slack does not find (users_not_found) gets not_in_workspace", async () => {
  assert.equal((await slackNotifyOptions(PROJECT, "user_bob", deps())).dm, "not_in_workspace");
});

test("a person whose email Ratel does not know gets no_email, not not_in_workspace", async () => {
  const noEmail = deps({ emailOf: async () => null });
  assert.equal((await slackNotifyOptions(PROJECT, "user_ana", noEmail)).dm, "no_email");
});

test("a connection with no DM scopes needs a reconnect, and channels still work", async () => {
  connection = { ...CONNECTION, scopes: null };
  assert.deepEqual(await slackNotifyOptions(PROJECT, "user_ana", deps()), {
    connected: true,
    dm: "reconnect_needed",
    channels: CHANNELS,
  });
});

test("no connection: not connected, nothing to choose", async () => {
  connection = null;
  assert.deepEqual(await slackNotifyOptions(PROJECT, "user_ana", deps()), {
    connected: false,
    dm: "reconnect_needed",
    channels: [],
  });
  connection = { ...CONNECTION, lost: true };
  assert.equal((await slackNotifyOptions(PROJECT, "user_ana", deps())).connected, false);
});
