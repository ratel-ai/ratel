import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { createDrizzleAuditStore } from "@/lib/agents/audit/store";
import { listSkippedSteps, setStepsSkipped } from "@/lib/console/onboarding/flow/queries";
import type { OnboardingFacts } from "@/lib/console/onboarding/flow/steps";
import { SETUP_ESTABLISHED } from "@/lib/console/onboarding/plan/marks";
import { readSetup } from "@/lib/console/onboarding/plan/setup";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { actOnAgentCard, type CardActionDeps, listAgentCards, readAgentCard } from "./actions";
import { CACHE_USAGE_CARD_ID, cacheUsageOffer } from "./cache-usage";
import { cardDto } from "./dto";
import type { ApproverRights } from "./rights";
import { CONNECT_GITHUB_CARD_ID, setupCardId, setupCards } from "./setup";
import { type CardStore, createDrizzleCardStore } from "./store";

/**
 * Ratel's own cards in "Needs you", with the project's skips in the database: the setup of a new
 * project, and the GitHub offer of one that had runs before the setup had cards (PROJECT, SECOND,
 * OTHER_PROJECT).
 */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const SECOND = "11111111-1111-4111-8111-222222222222";
const SAMPLE = "11111111-1111-4111-8111-333333333333";
const EMPTY = "11111111-1111-4111-8111-555555555555";
const OTHER_ORG = "22222222-2222-4222-8222-333333333333";
const OTHER_PROJECT = "11111111-1111-4111-8111-444444444444";
const THREAD = "44444444-4444-4444-8444-444444444444";
const EMPTY_THREAD = "44444444-4444-4444-8444-555555555555";
const ADMIN: ApproverRights = { kind: "member", role: "admin" };

let client: PGlite;
let db: ReturnType<typeof getDb>;
let store: CardStore;
const learned: string[] = [];
/** What the data of a new project says of each step. */
let facts: OnboardingFacts;

const project = (id: string, org: string, name: string, demo = false) =>
  `insert into projects (id, organization_id, name, slug, is_demo) values ('${id}', '${org}', '${name}', '${name}', ${demo});`;

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme'), ('${OTHER_ORG}', 'Beta', 'beta');
    ${project(PROJECT, ORG, "agent")}
    ${project(SECOND, ORG, "second")}
    ${project(SAMPLE, ORG, "sample", true)}
    ${project(EMPTY, ORG, "empty")}
    ${project(OTHER_PROJECT, OTHER_ORG, "other")}
    insert into agent_threads (id, project_id, organization_id, title) values ('${THREAD}', '${PROJECT}', '${ORG}', 'Scorers'), ('${EMPTY_THREAD}', '${EMPTY}', '${ORG}', 'Costs');
  `);
  db = drizzle(client) as unknown as ReturnType<typeof getDb>;
  store = createDrizzleCardStore(db);
});

beforeEach(async () => {
  await client.exec(
    "delete from agent_cards; delete from agent_setup_card_dismissals; delete from organization_github_installations; delete from onboarding_skipped_steps; delete from events",
  );
  for (const established of [PROJECT, SECOND, OTHER_PROJECT]) {
    await setStepsSkipped(established, [SETUP_ESTABLISHED], true, db);
  }
  facts = { name: "done", github: "todo", traces: "todo", dashboards: "todo", alert: "todo" };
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
    setup: setupCards(db, {
      steps: () => ["github", "traces", "first_run", "watch"],
      skipSteps: (projectId, steps) => setStepsSkipped(projectId, steps, true, db),
      setup: async ({ projectId, organizationId, actor }) =>
        rights &&
        readSetup(
          {
            project: {
              id: projectId,
              name: "agent",
              createdAt: new Date("2026-12-18T09:00:00Z"),
              isDemo: projectId === SAMPLE,
            },
            organization: { id: organizationId, name: "Acme", slug: "acme" },
            member:
              rights.kind === "member"
                ? { externalId: actor, role: rights.role === "admin" ? "admin" : "member" }
                : null,
            restricted,
          },
          {
            facts: async () => facts,
            skipped: (id) => listSkippedSteps(id, db),
            hasRun: async () => facts.traces === "done",
            firstRunWords: async () => null,
            githubDismissed: async () => false,
            lastShippedFix: async () => null,
            complete: async () => {},
            report: assert.fail,
            now: () => new Date("2026-12-18T10:00:00Z"),
          },
        ),
      rights: async () => rights,
      restricted: async () => restricted,
      appReady: async () => appReady,
      offers: [
        cacheUsageOffer(db, {
          rights: async () => rights,
          restricted: async () => restricted,
          now: () => new Date("2026-12-18T10:00:00Z"),
        }),
      ],
    }),
    audit: createDrizzleAuditStore(db),
    checkApprover: async () => null,
    applyOperation: async () => ({ ok: true, data: {} }),
    postToThread: async () => assert.fail("the card has no thread"),
    learn: async (signal) => {
      learned.push(signal.signal);
    },
    surface: "ui",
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
    step: "github",
    topic: ["Setup", "GitHub"],
  });
  assert.equal(dto.threadHref, null);
  assert.deepEqual(dto.actions, ["skip"]);
});

test("no GitHub offer where it is not true or of no use", async () => {
  assert.deepEqual(await ids(), SHOWN);
  assert.deepEqual(await ids(PROJECT, { appReady: false }), [], "no GitHub App on this install");
  assert.deepEqual(await ids(PROJECT, { rights: { kind: "member", role: "member" } }), []);
  assert.deepEqual(await ids(PROJECT, { rights: { kind: "api-key", scopes: [] } }), []);
  assert.deepEqual(await ids(PROJECT, { rights: null }), []);
  assert.deepEqual(await ids(PROJECT, { restricted: true }), [], "a support session connects none");
  assert.deepEqual(await ids(SAMPLE), [], "a sample project");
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
        "This card has nothing to accept or defer. Skip it, or a person does its step on the project's Overview.",
    });
  }
  assert.ok((await act({ cardId, action: "skip" })).ok);
  assert.deepEqual(await ids(), []);
});

test("a new project has one setup card, first, with its place in the count; a skip shows the next", async () => {
  const front = async (who: Who = {}) => {
    const [card] = await listed(EMPTY, who);
    return [card?.setup?.step, card?.setup?.progress?.index, card?.setup?.progress?.total];
  };
  assert.deepEqual(await front(), ["github", 1, 4]);
  assert.deepEqual(await front({ rights: { kind: "member", role: "member" } }), ["traces", 1, 3]);

  const skip = (step: string) =>
    actOnAgentCard(
      { projectId: EMPTY, cardId: setupCardId(step).slice(0, 8), action: "skip" },
      deps(),
    );
  assert.ok((await skip("github")).ok);
  assert.deepEqual(await front(), ["traces", 2, 4]);
  assert.deepEqual(await front({ user: "ben" }), ["traces", 2, 4], "a skip is the project's");

  assert.ok((await skip("traces")).ok);
  assert.deepEqual(await front(), ["traces", 2, 4], "the next card needs a run: its way stays");
  facts = { ...facts, traces: "done" };
  assert.deepEqual(await front(), ["first_run", 3, 4]);
  assert.ok((await skip("first_run")).ok);
  assert.ok((await skip("watch")).ok);
  assert.deepEqual(await ids(EMPTY), []);
});

test("the setup card waits behind an urgent card of the agent only", async () => {
  const found = async (title: string, severity: "critical" | "info") => {
    const made = await store.recordFinding(
      {
        projectId: EMPTY,
        organizationId: ORG,
        threadId: EMPTY_THREAD,
        runJobId: null,
        kind: "notification",
        severity,
        title,
        summary: title,
        evidence: [],
      },
      { dailyCap: 50, minSeverity: "info", dayStart: new Date(0) },
    );
    assert.ok(made.outcome === "created");
    return made.card.id;
  };
  const calm = await found("Costs are stable", "info");
  const urgent = await found("Every run fails", "critical");
  assert.deepEqual(await ids(EMPTY), [urgent, CONNECT_GITHUB_CARD_ID, calm]);
});

test("an offer that cannot be read leaves the other cards in the list", async () => {
  const broken = {
    id: "99999999-0000-4000-8000-000000000000",
    read: () => Promise.reject(new Error("statement timeout")),
    dismiss: async () => {},
  };
  const cards = setupCards(db, {
    rights: async () => ADMIN,
    restricted: async () => false,
    appReady: async () => true,
    offers: [broken],
    steps: () => [],
    skipSteps: async () => {},
    setup: async () =>
      ({ front: null, cards: [], extras: [], established: true, over: true }) as never,
  });
  const listed = await cards.list({
    projectId: PROJECT,
    organizationId: ORG,
    actor: "ana",
    name: "ana",
  });
  assert.deepEqual(
    listed.map((card) => card.id),
    [CONNECT_GITHUB_CARD_ID],
  );
});

test("the cache usage offer comes last, once the setup is over, and its skip is the member's own", async () => {
  await client.exec(
    `insert into events (project_id, received_at, input_tokens, output_tokens)
     select id, '2026-12-18T09:00:00Z', 4000, 50 from projects, generate_series(1, 20)
     where id in ('${PROJECT}', '${EMPTY}')`,
  );
  assert.deepEqual(await ids(EMPTY), [CONNECT_GITHUB_CARD_ID], "one setup card at a time");
  assert.deepEqual(await ids(), [CONNECT_GITHUB_CARD_ID, CACHE_USAGE_CARD_ID]);

  const cardId = CACHE_USAGE_CARD_ID.slice(0, 8);
  assert.deepEqual(await act({ cardId, action: "accept" }), {
    ok: false,
    error:
      "This card has nothing to accept or defer. Skip it, or follow its setup.prompt in the code of the agent.",
  });
  const skipped = await act({ cardId, action: "skip" });
  assert.ok(skipped.ok);
  assert.equal(skipped.card.myState?.status, "skipped");
  assert.deepEqual(await ids(), [CONNECT_GITHUB_CARD_ID]);
  assert.deepEqual(await ids(PROJECT, { user: "ben" }), [
    CONNECT_GITHUB_CARD_ID,
    CACHE_USAGE_CARD_ID,
  ]);
  assert.deepEqual(await listSkippedSteps(PROJECT, db), [SETUP_ESTABLISHED], "no step is skipped");
});
