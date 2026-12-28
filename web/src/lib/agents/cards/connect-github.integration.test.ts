import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createDrizzleAuditStore } from "@/lib/agents/audit/store";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { actOnAgentCard, type CardActionDeps, listAgentCards, readAgentCard } from "./actions";
import { CONNECT_GITHUB_CARD_ID, connectGitHubCard } from "./connect-github";
import { cardDto } from "./dto";
import type { ApproverRights } from "./rights";
import { type CardStore, createDrizzleCardStore } from "./store";

/** Ratel's own card in "Needs you": connect GitHub, while the organization has no installation. */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const SECOND = "11111111-1111-4111-8111-222222222222";
const SAMPLE = "11111111-1111-4111-8111-333333333333";
const EMPTY = "11111111-1111-4111-8111-555555555555";
const OTHER_ORG = "22222222-2222-4222-8222-333333333333";
const OTHER_PROJECT = "11111111-1111-4111-8111-444444444444";
const THREAD = "44444444-4444-4444-8444-444444444444";
const ADMIN: ApproverRights = { kind: "member", role: "admin" };

let client: PGlite;
let db: ReturnType<typeof getDb>;
let store: CardStore;
const learned: string[] = [];

const project = (id: string, org: string, name: string, demo = false, tracesTo = "now()") =>
  `insert into projects (id, organization_id, name, slug, is_demo, trace_turns_built_through) values ('${id}', '${org}', '${name}', '${name}', ${demo}, ${tracesTo});`;

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme'), ('${OTHER_ORG}', 'Beta', 'beta');
    ${project(PROJECT, ORG, "agent")}
    ${project(SECOND, ORG, "second")}
    ${project(SAMPLE, ORG, "sample", true)}
    ${project(EMPTY, ORG, "empty", false, "null")}
    ${project(OTHER_PROJECT, OTHER_ORG, "other")}
    insert into agent_threads (id, project_id, organization_id, title) values ('${THREAD}', '${PROJECT}', '${ORG}', 'Scorers');
  `);
  db = drizzle(client) as unknown as ReturnType<typeof getDb>;
  store = createDrizzleCardStore(db);
});

beforeEach(async () => {
  await client.exec(
    "delete from agent_cards; delete from agent_setup_card_dismissals; delete from organization_github_installations",
  );
  learned.length = 0;
});

after(async () => {
  await client.close();
});

type Who = {
  user?: string;
  rights?: ApproverRights | null;
  appReady?: boolean;
  restricted?: boolean;
};

function deps({
  user = "ana",
  rights = ADMIN,
  appReady = true,
  restricted = false,
}: Who = {}): CardActionDeps {
  return {
    getSession: async () => ({ user: { id: user, externalId: user, name: user } }),
    findProjectScope: async (projectId) => ({
      project: { id: projectId },
      organization: { id: projectId === OTHER_PROJECT ? OTHER_ORG : ORG },
    }),
    isRestricted: async () => restricted,
    store,
    setup: connectGitHubCard(db, {
      rights: async () => rights,
      restricted: async () => restricted,
      appReady: async () => appReady,
    }),
    audit: createDrizzleAuditStore(db),
    checkApprover: async () => null,
    applyOperation: async () => ({ ok: true, data: {} }),
    postToThread: async () => assert.fail("the card has no thread"),
    learn: async (signal) => {
      learned.push(signal.signal);
    },
    surface: "ui",
    invalidate: () => {},
    now: () => new Date("2026-12-18T10:00:00Z"),
  };
}

async function listed(projectId = PROJECT, who: Who = {}) {
  const result = await listAgentCards({ projectId }, deps(who));
  assert.ok(result.ok);
  return result.cards;
}
const ids = async (projectId = PROJECT, who: Who = {}) =>
  (await listed(projectId, who)).map((card) => card.id);
const act = (input: Record<string, unknown>, who: Who = {}) =>
  actOnAgentCard({ projectId: PROJECT, cardId: CONNECT_GITHUB_CARD_ID, ...input }, deps(who));

const SHOWN = [CONNECT_GITHUB_CARD_ID];

test("an admin gets the card last, below the agent's own, with a link and no thread", async () => {
  const made = await store.recordFinding(
    {
      projectId: PROJECT,
      organizationId: ORG,
      threadId: THREAD,
      runJobId: null,
      kind: "notification",
      severity: "info",
      title: "Costs are stable",
      summary: "Nothing changed.",
      evidence: [],
    },
    { dailyCap: 50, minSeverity: "info", dayStart: new Date(0) },
  );
  assert.ok(made.outcome === "created");
  const cards = await listed();
  assert.deepEqual(
    cards.map((card) => card.id),
    [made.card.id, CONNECT_GITHUB_CARD_ID],
  );
  const dto = cardDto(cards[1] as (typeof cards)[number]);
  assert.deepEqual(dto.setup, {
    id: "connect_github",
    label: "Connect GitHub",
    href: `/project/${PROJECT}/settings/repositories`,
  });
  assert.equal(dto.threadHref, null);
  assert.deepEqual(dto.actions, ["skip"]);
});

test("no card where it is not true or of no use", async () => {
  assert.deepEqual(await ids(), SHOWN);
  assert.deepEqual(await ids(PROJECT, { appReady: false }), [], "no GitHub App on this install");
  assert.deepEqual(await ids(PROJECT, { rights: { kind: "member", role: "member" } }), []);
  assert.deepEqual(await ids(PROJECT, { rights: { kind: "api-key", scopes: [] } }), []);
  assert.deepEqual(await ids(PROJECT, { rights: null }), []);
  assert.deepEqual(await ids(PROJECT, { restricted: true }), [], "a support session connects none");
  assert.deepEqual(await ids(SAMPLE), [], "a sample project");
  assert.deepEqual(await ids(EMPTY), [], "no trace yet: the setup guide stands alone");
});

test("the card goes once the organization connects GitHub, in each of its projects only", async () => {
  await client.exec(
    `insert into organization_github_installations (organization_id, installation_id, account, granted_by) values ('${ORG}', 1, 'acme', 'ana')`,
  );
  assert.deepEqual(await ids(), []);
  assert.deepEqual(await ids(SECOND), []);
  assert.deepEqual(await ids(OTHER_PROJECT), SHOWN);
  assert.deepEqual(await act({ action: "skip" }), {
    ok: false,
    error: "This card does not exist.",
  });
});

test("a dismiss lasts for that member, in every project of the organization", async () => {
  const dismissed = await act({ action: "skip" });
  assert.ok(dismissed.ok);
  assert.equal(dismissed.card.myState?.status, "skipped");
  assert.ok((await act({ action: "skip" })).ok, "a second dismiss changes nothing");
  assert.deepEqual(await ids(), []);
  assert.deepEqual(await ids(SECOND), []);
  assert.deepEqual(await ids(OTHER_PROJECT), SHOWN, "another organization");
  assert.deepEqual(await ids(PROJECT, { user: "ben" }), SHOWN, "another member");
  assert.deepEqual(learned, [], "it teaches the agent nothing");
  const read = await readAgentCard({ projectId: PROJECT, cardId: CONNECT_GITHUB_CARD_ID }, deps());
  assert.ok(read.ok, "still read by its id, as any dismissed card");
});

test("the short id reads and dismisses it, and nothing but a dismiss applies", async () => {
  const cardId = CONNECT_GITHUB_CARD_ID.slice(0, 8);
  assert.ok((await readAgentCard({ projectId: PROJECT, cardId }, deps())).ok);
  for (const action of ["accept", "reject", "ack", "defer"]) {
    assert.deepEqual(await act({ cardId, action }), {
      ok: false,
      error:
        "This card has nothing to accept or defer. Skip it, or a person connects GitHub in Settings > Repositories.",
    });
  }
  assert.ok((await act({ cardId, action: "skip" })).ok);
  assert.deepEqual(await ids(), []);
});
