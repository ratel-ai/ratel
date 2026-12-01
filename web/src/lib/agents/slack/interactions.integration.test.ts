import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { z } from "zod";
import { type AuditStore, createDrizzleAuditStore } from "@/lib/agents/audit/store";
import { actOnAgentCard } from "@/lib/agents/cards/actions";
import { approverRefusal } from "@/lib/agents/cards/rights";
import { type CardStore, createDrizzleCardStore } from "@/lib/agents/cards/store";
import { forbidden } from "@/lib/mcp/errors";
import { callerRole } from "@/lib/mcp/operations/monitoring/deps";
import { buildRegistry, defineOperation } from "@/lib/mcp/registry";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { slackActor } from "@/lib/views/slack/link";
import { verifySlackRequest } from "@/lib/views/slack/signature";
import { handleSlackInteraction, type InteractionDeps, isSlackResponseUrl } from "./interactions";
import {
  CARD_ACTION_IDS,
  CONNECT_ACTION_ID,
  FEEDBACK_ACTION_ID,
  FEEDBACK_BLOCK_ID,
  REJECT_CALLBACK_ID,
} from "./message";

const ORG = "22222222-2222-4222-8222-222222222222";
const OTHER_ORG = "66666666-6666-4666-8666-666666666666";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const THREAD = "44444444-4444-4444-8444-444444444444";
const SIGNING = "8f742231b10e8888abcd99yyyzzz85a5";
const RESPONSE_URL = "https://hooks.slack.com/actions/T1/1/abc";
const limits = { dailyCap: 20, minSeverity: "low" as const, dayStart: new Date(0) };

let client: PGlite;
let cards: CardStore;
let audit: AuditStore;
let enabled: boolean;
let linked: Map<string, { userId: string; userName: string }>;
let roles: Map<string, string>;
let held: boolean;
let applied: string[];
let replies: { url: string; text: string }[];
let modals: { triggerId: string; view: Record<string, unknown> }[];
let pending: Promise<void>[];
let logs: { event: string; fields: Record<string, unknown> }[];
/** Slack refuses each answer to a press, or each modal, with this code. */
let replyCode: string | null;
let modalCode: string | null;

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug) values ('${PROJECT}', '${ORG}', 'Agent', 'agent');
    insert into agent_threads (id, project_id, organization_id, title) values ('${THREAD}', '${PROJECT}', '${ORG}', 'Scorers');
  `);
  const db = drizzle(client) as unknown as ReturnType<typeof getDb>;
  cards = createDrizzleCardStore(db);
  audit = createDrizzleAuditStore(db);
});

beforeEach(async () => {
  await client.exec("delete from agent_cards; delete from agent_audit_entries");
  enabled = true;
  linked = new Map([["U-ADA", { userId: "ext-ada", userName: "Ada" }]]);
  roles = new Map([["ext-ada", "admin"]]);
  held = false;
  applied = [];
  replies = [];
  modals = [];
  pending = [];
  logs = [];
  replyCode = null;
  modalCode = null;
});

after(async () => {
  await client.close();
});

test("a linked Slack user accepts: it runs as the Project Agent and the audit names them on slack", async () => {
  const card = await proposal();
  const answer = await press(buttonBody(CARD_ACTION_IDS.accept, card, "U-ADA"));
  assert.deepEqual(answer, { status: 200 });
  await Promise.all(pending);
  assert.deepEqual(applied, ["change_scorer"]);
  const stored = await cards.getCard(PROJECT, card);
  assert.equal(stored?.status, "resolved");
  assert.equal(stored?.resolvedBy, "ext-ada");
  assert.equal(stored?.resolvedVia, "slack");
  const [entry] = await audit.listForCard(card);
  assert.equal(entry?.approverId, "ext-ada");
  assert.equal(entry?.approverName, "Ada");
  assert.equal(entry?.surface, "slack");
  assert.equal(entry?.operationId, "change_scorer");
  assert.deepEqual(replies, []);
});

test("Accept from Slack checks the approver's rights: a member without the admin role cannot run an admin-only operation", async () => {
  roles.set("ext-ada", "member");
  const card = await proposal();
  assert.deepEqual(await press(buttonBody(CARD_ACTION_IDS.accept, card, "U-ADA")), { status: 200 });
  await Promise.all(pending);
  assert.deepEqual(applied, []);
  assert.equal((await cards.getCard(PROJECT, card))?.status, "open", "the card stays open");
  assert.match(replies[0]?.text ?? "", /^You cannot accept this card: Only an admin/);
  assert.equal((await audit.listForCard(card)).length, 0);
});

test("a linked Slack user who is no longer a member of the organization gets nothing from any button", async () => {
  roles.delete("ext-ada");
  const card = await proposal();
  for (const action of [CARD_ACTION_IDS.accept, CARD_ACTION_IDS.skip, CARD_ACTION_IDS.reject]) {
    assert.deepEqual(await press(buttonBody(action, card, "U-ADA")), { status: 200 });
  }
  await Promise.all(pending);
  assert.deepEqual(applied, []);
  assert.deepEqual(modals, [], "the reject form does not open");
  assert.equal((await cards.getCard(PROJECT, card))?.status, "open");
  assert.equal((await cards.userStates("ext-ada", [card])).size, 0, "nothing was skipped");
  assert.equal(replies.length, 3);
  for (const reply of replies) assert.match(reply.text, /not a member of this organization/);
  assert.equal((await audit.listForCard(card)).length, 0);
});

test("a button press while the workspace is on hold does nothing, as the console", async () => {
  held = true;
  const card = await proposal();
  await press(buttonBody(CARD_ACTION_IDS.accept, card, "U-ADA"));
  await press(buttonBody(CARD_ACTION_IDS.skip, card, "U-ADA"));
  await Promise.all(pending);
  assert.deepEqual(applied, []);
  assert.equal((await cards.getCard(PROJECT, card))?.status, "open");
  assert.equal((await cards.userStates("ext-ada", [card])).size, 0);
  for (const reply of replies) assert.match(reply.text, /not open yet/);
});

test("Reject on a private card of another member opens no form and shows nothing of it", async () => {
  const made = await cards.recordFinding(
    {
      projectId: PROJECT,
      organizationId: ORG,
      threadId: THREAD,
      runJobId: null,
      kind: "proposal",
      severity: "medium",
      title: "Private answer for Grace",
      summary: "Only Grace sees this.",
      evidence: [],
      action: { operationId: "change_scorer", params: { name: "refunds" } },
      privateTo: "ext-grace",
    },
    limits,
  );
  assert.ok(made.outcome === "created");
  await press(buttonBody(CARD_ACTION_IDS.reject, made.card.id, "U-ADA"));
  await Promise.all(pending);
  assert.deepEqual(modals, []);
});

test("an unlinked Slack user gets the connect prompt, and nothing runs", async () => {
  const card = await proposal();
  assert.deepEqual(await press(buttonBody(CARD_ACTION_IDS.accept, card, "U-EVE")), { status: 200 });
  await Promise.all(pending);
  assert.deepEqual(applied, []);
  assert.equal((await cards.getCard(PROJECT, card))?.status, "open");
  assert.equal(replies.length, 1);
  assert.equal(replies[0]?.url, RESPONSE_URL);
  assert.match(replies[0]?.text ?? "", /Connect your Slack account to Ratel/);
  assert.equal((await audit.listForCard(card)).length, 0);
});

test("a bad signature, an old one, or a workspace of another organization is refused", async () => {
  const card = await proposal();
  const body = buttonBody(CARD_ACTION_IDS.accept, card, "U-ADA");
  const now = Math.floor(Date.now() / 1000);
  const wrong = new Headers({
    "x-slack-request-timestamp": String(now),
    "x-slack-signature": sign(body, now, "0000000000000000000000000000000a"),
  });
  assert.deepEqual(await handleSlackInteraction(body, wrong, deps()), { status: 401 });
  const old = new Headers({
    "x-slack-request-timestamp": String(now - 3_600),
    "x-slack-signature": sign(body, now - 3_600),
  });
  assert.deepEqual(await handleSlackInteraction(body, old, deps()), { status: 401 });
  assert.deepEqual(await press(body, { organizations: [OTHER_ORG] }), { status: 401 });
  await Promise.all(pending);
  assert.deepEqual(applied, []);
  assert.equal((await cards.getCard(PROJECT, card))?.status, "open");
});

test("with the flag off, the endpoint refuses and nothing runs", async () => {
  const card = await proposal();
  enabled = false;
  assert.deepEqual(await press(buttonBody(CARD_ACTION_IDS.accept, card, "U-ADA")), { status: 403 });
  await Promise.all(pending);
  assert.deepEqual(applied, []);
});

test("Reject opens a feedback modal; its submission rejects the card with the feedback", async () => {
  const card = await proposal();
  assert.deepEqual(await press(buttonBody(CARD_ACTION_IDS.reject, card, "U-ADA")), { status: 200 });
  assert.equal(modals.length, 1);
  assert.equal(modals[0]?.triggerId, "trigger-1");
  assert.equal(modals[0]?.view.callback_id, REJECT_CALLBACK_ID);
  assert.equal((await cards.getCard(PROJECT, card))?.status, "open");

  const submission = new URLSearchParams({
    payload: JSON.stringify({
      type: "view_submission",
      team: { id: "T1" },
      user: { id: "U-ADA" },
      view: {
        callback_id: REJECT_CALLBACK_ID,
        private_metadata: modals[0]?.view.private_metadata,
        state: {
          values: { [FEEDBACK_BLOCK_ID]: { [FEEDBACK_ACTION_ID]: { value: " Not now " } } },
        },
      },
    }),
  }).toString();
  assert.deepEqual(await press(submission), { status: 200 });
  await Promise.all(pending);
  const stored = await cards.getCard(PROJECT, card);
  assert.equal(stored?.outcome, "rejected");
  assert.equal(stored?.feedback, "Not now");
  assert.equal(stored?.resolvedVia, "slack");
});

test("skip and defer are the person's own and answer them alone; a second accept says who won", async () => {
  const card = await proposal();
  await press(buttonBody(CARD_ACTION_IDS.skip, card, "U-ADA"));
  const deferBody = new URLSearchParams({
    payload: JSON.stringify({
      type: "block_actions",
      team: { id: "T1" },
      user: { id: "U-ADA" },
      response_url: RESPONSE_URL,
      actions: [
        {
          action_id: CARD_ACTION_IDS.defer,
          selected_option: { value: JSON.stringify({ p: PROJECT, c: card, d: "1h" }) },
        },
      ],
    }),
  }).toString();
  await press(deferBody);
  await Promise.all(pending);
  assert.equal((await cards.getCard(PROJECT, card))?.status, "open");
  assert.deepEqual(
    replies.map(({ text }) => text.split(".")[0]),
    ["Skipped for you", "Deferred for you"],
  );

  linked.set("U-GRACE", { userId: "ext-grace", userName: "Grace" });
  roles.set("ext-grace", "member");
  replies = [];
  pending = [];
  await press(buttonBody(CARD_ACTION_IDS.accept, card, "U-ADA"));
  await Promise.all(pending);
  pending = [];
  await press(buttonBody(CARD_ACTION_IDS.accept, card, "U-GRACE"));
  await Promise.all(pending);
  assert.equal(replies.length, 1);
  assert.match(replies[0]?.text ?? "", /Already resolved by Ada: accepted in Slack/);
});

test("an answer to a press that Slack refuses, or that has nowhere to go, is logged with its code", async () => {
  const card = await proposal();
  replyCode = "http_404";
  await press(buttonBody(CARD_ACTION_IDS.accept, card, "U-EVE"));
  await press(buttonBody(CARD_ACTION_IDS.accept, card, "U-EVE", { response_url: undefined }));
  await press(
    buttonBody(CARD_ACTION_IDS.accept, card, "U-EVE", { response_url: "https://x.test/" }),
  );
  assert.deepEqual(logs, [
    { event: "agent_card_slack_reply_failed", fields: { code: "http_404" } },
    { event: "agent_card_slack_reply_failed", fields: { code: "no_response_url" } },
    { event: "agent_card_slack_reply_failed", fields: { code: "bad_response_url" } },
  ]);
});

test("a feedback form that Slack refuses to open is logged with Slack's code", async () => {
  const card = await proposal();
  modalCode = "expired_trigger_id";
  assert.deepEqual(await press(buttonBody(CARD_ACTION_IDS.reject, card, "U-ADA")), { status: 200 });
  assert.deepEqual(logs, [
    { event: "agent_card_slack_modal_failed", fields: { code: "expired_trigger_id" } },
  ]);
  assert.match(replies[0]?.text ?? "", /could not open the feedback form/);
});

test("a signed press that runs nothing is logged with the reason, never with its words", async () => {
  const card = await proposal();
  const form = (payload: unknown) =>
    new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
  const cases: Array<[string, Record<string, unknown>]> = [
    [
      buttonBody("card.unknown", card, "U-ADA"),
      { reason: "unknown_action", payload_type: "block_actions" },
    ],
    [
      buttonBody(CARD_ACTION_IDS.accept, card, "U-ADA", {
        actions: [{ action_id: CARD_ACTION_IDS.accept, value: "the secret plan" }],
      }),
      { reason: "bad_card_ref", payload_type: "block_actions" },
    ],
    [
      buttonBody(CARD_ACTION_IDS.accept, card, "U-ADA", { actions: [] }),
      { reason: "no_action", payload_type: "block_actions" },
    ],
    [
      buttonBody(CARD_ACTION_IDS.accept, card, "U-ADA", { user: {} }),
      { reason: "no_user", payload_type: "block_actions" },
    ],
    [
      form({ type: "shortcut", team: { id: "T1" }, user: { id: "U-ADA" } }),
      { reason: "unknown_type", payload_type: "shortcut" },
    ],
    [
      form({
        type: "view_submission",
        team: { id: "T1" },
        user: { id: "U-ADA" },
        view: { callback_id: "another.form" },
      }),
      { reason: "unknown_view", payload_type: "view_submission" },
    ],
    [
      buttonBody(CARD_ACTION_IDS.reject, card, "U-ADA", { trigger_id: undefined }),
      { reason: "no_trigger", payload_type: "block_actions" },
    ],
    [
      buttonBody(CARD_ACTION_IDS.reject, "99999999-9999-4999-8999-999999999999", "U-ADA"),
      { reason: "no_card", payload_type: "block_actions" },
    ],
  ];
  for (const [body, fields] of cases) {
    logs = [];
    assert.deepEqual(await press(body), { status: 200 });
    assert.deepEqual(logs, [{ event: "agent_slack_interaction_dropped", fields }]);
  }
  await Promise.all(pending);
  assert.deepEqual(applied, []);
  assert.doesNotMatch(JSON.stringify(logs), /secret plan/);
});

test("a press of a link button runs nothing and logs nothing: the link is the action", async () => {
  const card = await proposal();
  for (const actionId of [CARD_ACTION_IDS.open, CONNECT_ACTION_ID]) {
    assert.deepEqual(await press(buttonBody(actionId, card, "U-ADA")), { status: 200 });
  }
  assert.deepEqual(logs, []);
});

test("only Slack's own hooks receive an answer", () => {
  assert.equal(isSlackResponseUrl(RESPONSE_URL), true);
  for (const raw of [
    "http://hooks.slack.com/x",
    "https://evil.test/x",
    "https://hooks.slack.com.evil.test/",
    "x",
  ])
    assert.equal(isSlackResponseUrl(raw), false);
});

/** The card's operation, as an admin-only change: its own rule refuses other members. */
const adminOnlyRegistry = buildRegistry([
  defineOperation({
    id: "change_scorer",
    domain: "writes",
    title: "Change a scorer",
    description: "Change a scorer.",
    scope: "project",
    mutates: true,
    params: z.object({ projectId: z.string().optional(), name: z.string() }),
    authorize: async (ctx) => {
      if (callerRole(ctx) !== "admin") throw forbidden("Only an admin changes a scorer.");
    },
    execute: async () => ({ data: {} }),
  }),
]);

async function proposal(): Promise<string> {
  const result = await cards.recordFinding(
    {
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
    },
    limits,
  );
  assert.ok(result.outcome === "created");
  return result.card.id;
}

function buttonBody(
  actionId: string,
  cardId: string,
  slackUserId: string,
  over: Record<string, unknown> = {},
): string {
  return new URLSearchParams({
    payload: JSON.stringify({
      type: "block_actions",
      team: { id: "T1" },
      user: { id: slackUserId },
      response_url: RESPONSE_URL,
      trigger_id: "trigger-1",
      actions: [{ action_id: actionId, value: JSON.stringify({ p: PROJECT, c: cardId }) }],
      ...over,
    }),
  }).toString();
}

function sign(body: string, timestamp: number, secret = SIGNING): string {
  return `v0=${createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex")}`;
}

function press(body: string, options: { organizations?: string[] } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const headers = new Headers({
    "x-slack-request-timestamp": String(now),
    "x-slack-signature": sign(body, now),
  });
  return handleSlackInteraction(body, headers, deps(options.organizations ?? [ORG]));
}

function deps(organizations: string[] = [ORG]): InteractionDeps {
  return {
    verify: (body, headers) =>
      verifySlackRequest(body, headers, {
        organizationsOfTeam: async () => organizations,
        signingSecret: async (organizationId) => (organizationId === ORG ? SIGNING : null),
        now: () => new Date(),
      }),
    project: async (projectId) =>
      projectId === PROJECT ? { id: PROJECT, organizationId: ORG } : null,
    enabled: async () => enabled,
    actor: (who) =>
      slackActor(who, {
        find: async ({ slackUserId }) => {
          const link = linked.get(slackUserId);
          return link ? { organizationId: ORG, teamId: "T1", slackUserId, ...link } : null;
        },
        origin: "https://ratel.test",
      }),
    getCard: (projectId, cardId) => cards.getCard(projectId, cardId),
    memberRole: async (organizationId, userId) =>
      organizationId === ORG ? (roles.get(userId) ?? null) : null,
    onHold: async () => held,
    act: (input, access, approver) =>
      actOnAgentCard(input, {
        ...access,
        store: cards,
        audit,
        checkApprover: async (card, subject) =>
          approverRefusal(card, await approver(subject), {
            registry: adminOnlyRegistry,
            organization: { id: ORG, slug: "acme", effectivePlan: "pro" },
          }),
        applyOperation: async (card) => {
          applied.push(card.action?.operationId ?? "");
          return { ok: true, data: { done: true } };
        },
        postToThread: async () => {},
        surface: "slack",
        now: () => new Date(),
      }),
    openModal: async (_target, triggerId, view) => {
      modals.push({ triggerId, view });
      return modalCode ? { ok: false, code: modalCode } : { ok: true };
    },
    respond: async (url, message) => {
      replies.push({ url, text: message.text });
      return replyCode ? { ok: false, code: replyCode } : { ok: true };
    },
    later: (work) => {
      pending.push(work());
    },
    log: (fields, event) => {
      logs.push({ event, fields });
    },
  };
}
