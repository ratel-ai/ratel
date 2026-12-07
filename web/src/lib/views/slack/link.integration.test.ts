import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import type { Session } from "@/lib/contracts/session";
import type { getDb } from "@/lib/platform/db/client";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { slackCaller } from "./api";
import { forgetOrganization } from "./forget";
import { finishLink, type LinkDeps, slackActor, startLink } from "./link";
import { makeLinkState } from "./state";
import * as store from "./store";
import { fakeSlack } from "./test-support";

const KEY = "k".repeat(64);
const ORG = "22222222-2222-4222-8222-222222222222";
const OTHER_ORG = "33333333-3333-4333-8333-333333333333";
const CLIENT_ID = "1234567890.0987654321";
const SECRET = "s3cretClientSecretValue0";
const CODE = "s3cret-code";
const REDIRECT = "https://ratel.test/api/integrations/slack/link/callback";
const NOW = new Date("2026-11-30T10:00:00Z");

const ADA: Session = {
  user: {
    id: "u-ada",
    externalId: "ext-ada",
    email: "ada@example.com",
    name: "Ada Lovelace",
    username: null,
    avatarUrl: null,
  },
  organization: { id: ORG, name: "Acme", slug: "acme" },
  role: "member",
  memberships: [{ organization: { id: ORG, name: "Acme", slug: "acme" }, role: "member" }],
};
const OUTSIDER: Session = {
  ...ADA,
  user: { ...ADA.user, id: "u-eve", externalId: "ext-eve", name: "Eve" },
  organization: { id: OTHER_ORG, name: "Other", slug: "other" },
  memberships: [{ organization: { id: OTHER_ORG, name: "Other", slug: "other" }, role: "admin" }],
};

let client: Awaited<ReturnType<typeof createMigratedPGlite>>;
let db: ReturnType<typeof getDb>;
let slack: Awaited<ReturnType<typeof fakeSlack>>;
let session: Session | null;
let restricted: boolean;
let agentsOn: boolean;
let seen: unknown[];

before(async () => {
  client = await createMigratedPGlite();
  db = drizzle(client, { schema }) as unknown as ReturnType<typeof getDb>;
  slack = await fakeSlack();
});
beforeEach(async () => {
  await client.exec("delete from slack_connections; delete from slack_user_links");
  await store.saveSlackConnection(
    { organizationId: ORG, teamId: "T1", teamName: "Acme", token: "xoxb-1", actor: "a", key: KEY },
    db,
  );
  session = ADA;
  restricted = false;
  agentsOn = true;
  seen = [];
  slack.received = [];
  slack.json(signedIn({ user: "U1", team: "T1" }));
});
after(async () => {
  slack.close();
  await client.close();
});

test("a member signed in to Ratel proves their Slack user and gets linked", async () => {
  const started = await startLink(ORG, deps());
  assert.ok(started.ok);
  const url = new URL(started.location);
  assert.equal(url.origin + url.pathname, `${slack.url}/openid/connect/authorize`);
  assert.equal(url.searchParams.get("client_id"), CLIENT_ID);
  assert.equal(url.searchParams.get("scope"), "openid");
  assert.equal(url.searchParams.get("redirect_uri"), REDIRECT);
  assert.equal(url.searchParams.get("team"), "T1");

  const state = url.searchParams.get("state");
  const finished = await finishLink({ state, code: CODE, error: null }, deps());
  assert.deepEqual(finished, { ok: true, notice: "linked" });
  // The user token that came with the proof is not kept, so it is ended at once.
  assert.deepEqual(
    slack.received.map(({ path, params, authorization }) => [
      path,
      params.code ?? authorization,
      params.redirect_uri,
    ]),
    [
      ["/api/openid.connect.token", CODE, REDIRECT],
      ["/api/auth.revoke", "Bearer xoxp-s3cret", undefined],
    ],
  );
  assert.deepEqual(
    await store.findSlackUserLink({ organizationId: ORG, teamId: "T1", slackUserId: "U1" }, db),
    {
      organizationId: ORG,
      teamId: "T1",
      slackUserId: "U1",
      userId: "ext-ada",
      userName: "Ada Lovelace",
    },
  );
  assert.deepEqual(seen, [{ organization_id: ORG, actor: "ext-ada", outcome: "linked" }]);
  assert.doesNotMatch(JSON.stringify([started, finished, seen]), /s3cret|ada@example/);
});

test("the lookup returns the linked Ratel user, else a prompt to connect", async () => {
  const who = { organizationId: ORG, teamId: "T1", slackUserId: "U1" };
  const lookup = {
    find: (key: typeof who) => store.findSlackUserLink(key, db),
    origin: "https://ratel.test",
  };
  const before = await slackActor(who, lookup);
  assert.equal(before.linked, false);
  if (!before.linked) {
    assert.equal(
      before.prompt.url,
      `https://ratel.test/api/integrations/slack/link/start?organizationId=${ORG}`,
    );
    assert.match(before.prompt.text, /Connect your Slack account to Ratel/);
    assert.match(before.prompt.text, /Nothing was done/);
  }
  const started = await startLink(ORG, deps());
  assert.ok(started.ok);
  const state = new URL(started.location).searchParams.get("state");
  await finishLink({ state, code: CODE, error: null }, deps());
  assert.deepEqual(await slackActor(who, lookup), {
    linked: true,
    userId: "ext-ada",
    userName: "Ada Lovelace",
  });
});

test("nobody signed in, a non-member and a support session cannot start", async () => {
  session = null;
  assert.deepEqual(await startLink(ORG, deps()), {
    ok: false,
    status: 401,
    error: "Sign in to Ratel in this browser, then open the link from Slack again.",
  });
  session = OUTSIDER;
  assert.equal((await startLink(ORG, deps())).ok, false);
  session = ADA;
  restricted = true;
  assert.equal((await startLink(ORG, deps())).ok, false);
  restricted = false;
  assert.equal((await startLink("not-a-uuid", deps())).ok, false);
  assert.equal((await startLink(OTHER_ORG, deps())).ok, false);
  assert.equal(slack.received.length, 0);
});

test("a link for another Slack workspace, another person or an old state is refused", async () => {
  const state = (actor = "ext-ada", at = NOW) =>
    makeLinkState({ actor, organizationId: ORG, teamId: "T1" }, at, KEY);

  slack.json(signedIn({ user: "U1", team: "T2" }));
  assert.deepEqual(await finishLink({ state: state(), code: CODE, error: null }, deps()), {
    ok: true,
    notice: "wrong_workspace",
  });

  slack.json(signedIn({ user: "U1", team: "T1" }));
  assert.equal(
    (await finishLink({ state: state("ext-eve"), code: CODE, error: null }, deps())).ok,
    false,
  );
  const old = state("ext-ada", new Date(NOW.getTime() - 11 * 60_000));
  assert.equal((await finishLink({ state: old, code: CODE, error: null }, deps())).ok, false);
  assert.equal((await finishLink({ state: "x", code: CODE, error: null }, deps())).ok, false);

  // Slack refused, or the person said no: nothing is linked.
  assert.deepEqual(
    await finishLink({ state: state(), code: null, error: "access_denied" }, deps()),
    {
      ok: true,
      notice: "denied",
    },
  );
  slack.json({ ok: false, error: "invalid_code" });
  assert.deepEqual(await finishLink({ state: state(), code: CODE, error: null }, deps()), {
    ok: true,
    notice: "failed",
  });
  slack.json({ ok: true, id_token: "not.a-jwt" });
  assert.deepEqual(await finishLink({ state: state(), code: CODE, error: null }, deps()), {
    ok: true,
    notice: "failed",
  });

  // A member who left the organization since the start.
  session = { ...ADA, memberships: [] };
  slack.json(signedIn({ user: "U1", team: "T1" }));
  assert.equal((await finishLink({ state: state(), code: CODE, error: null }, deps())).ok, false);
  assert.equal((await client.query("select 1 from slack_user_links")).rows.length, 0);
});

test("with the agents flag off, start and callback refuse, call no Slack API and write no row", async () => {
  const started = await startLink(ORG, deps());
  assert.ok(started.ok);
  const state = new URL(started.location).searchParams.get("state");

  agentsOn = false;
  assert.deepEqual(await startLink(ORG, deps()), { ok: false, status: 404, error: "Not found." });
  assert.deepEqual(await finishLink({ state, code: CODE, error: null }, deps()), {
    ok: false,
    status: 404,
    error: "Not found.",
  });
  assert.deepEqual(slack.received, [], "no Slack call");
  assert.deepEqual(seen, [], "no event");
  assert.equal((await client.query("select 1 from slack_user_links")).rows.length, 0);
});

test("the last person to prove a Slack user keeps the link, and forget removes the links", async () => {
  const link = async (who: Session) => {
    session = who;
    const started = await startLink(ORG, deps());
    assert.ok(started.ok);
    const state = new URL(started.location).searchParams.get("state");
    return finishLink({ state, code: CODE, error: null }, deps());
  };
  await link(ADA);
  const grace: Session = {
    ...ADA,
    user: { ...ADA.user, id: "u-grace", externalId: "ext-grace", name: null, email: null },
  };
  await link(grace);
  const found = await store.findSlackUserLink(
    { organizationId: ORG, teamId: "T1", slackUserId: "U1" },
    db,
  );
  assert.equal(found?.userId, "ext-grace");
  assert.equal(found?.userName, "ext-grace");

  await forgetOrganization(ORG, db, {
    connection: async () => null,
    markLost: async () => {},
    call: async () => ({ ok: true, data: {} }),
  });
  assert.equal((await client.query("select 1 from slack_user_links")).rows.length, 0);
});

function deps(): LinkDeps {
  return {
    getSession: async () => session,
    isRestricted: async () => restricted,
    enabled: async () => agentsOn,
    connection: (organizationId) => store.getSlackConnection(organizationId, db, KEY),
    app: async () => ({ clientId: CLIENT_ID, clientSecret: SECRET }),
    call: slackCaller(slack.url, 500),
    save: (link) => store.saveSlackUserLink(link, db),
    observe: async (fields) => {
      seen.push(fields);
    },
    redirectUrl: REDIRECT,
    slackUrl: slack.url,
    now: () => NOW,
    key: KEY,
  };
}

/** What `openid.connect.token` answers: an id token whose claims name the Slack user. */
function signedIn({ user, team }: { user: string; team: string }) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = {
    "https://slack.com/user_id": user,
    "https://slack.com/team_id": team,
    email: "ada@example.com",
  };
  return {
    ok: true,
    access_token: "xoxp-s3cret",
    id_token: `${encode({ alg: "RS256" })}.${encode(claims)}.c2lnbmF0dXJl`,
  };
}
