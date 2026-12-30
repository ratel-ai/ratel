import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { AgentSubject } from "@/lib/agents/threads/actions";
import type { getDb } from "@/lib/platform/db/client";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { CACHE_USAGE_CARD_ID, cacheUsageOffer } from "./cache-usage";
import { cardDto } from "./dto";
import type { ApproverRights } from "./rights";

/** Ratel's own card in "Needs you": send the cache usage, while no model call reports it. */

const ORG = "22222222-2222-4222-8222-222222222222";
const PROJECT = "11111111-1111-4111-8111-111111111111";
const SECOND = "11111111-1111-4111-8111-222222222222";
const SAMPLE = "11111111-1111-4111-8111-333333333333";
const NOW = new Date("2026-12-18T10:00:00Z");

let client: PGlite;
let db: ReturnType<typeof getDb>;

before(async () => {
  client = await createMigratedPGlite();
  await client.exec(`
    insert into organizations (id, name, slug) values ('${ORG}', 'Acme', 'acme');
    insert into projects (id, organization_id, name, slug, is_demo) values
      ('${PROJECT}', '${ORG}', 'agent', 'agent', false),
      ('${SECOND}', '${ORG}', 'second', 'second', false),
      ('${SAMPLE}', '${ORG}', 'sample', 'sample', true);
  `);
  db = drizzle(client) as unknown as ReturnType<typeof getDb>;
});

beforeEach(async () => {
  await client.exec("delete from events; delete from agent_setup_card_dismissals");
});

after(async () => {
  await client.close();
});

type Calls = {
  count?: number;
  input?: number | null;
  output?: number | null;
  cached?: number | null;
  model?: string | null;
  at?: string;
};

async function calls(
  {
    count = 20,
    input = 4000,
    output = 50,
    cached = null,
    model = null,
    at = "2026-12-18T09:00:00Z",
  }: Calls = {},
  projectId = PROJECT,
) {
  await client.query(
    `insert into events (project_id, received_at, input_tokens, output_tokens, cached_tokens, model)
     select $1, $2, $3, $4, $5, $7 from generate_series(1, $6::int)`,
    [projectId, at, input, output, cached, count, model],
  );
}

type Who = { user?: string; rights?: ApproverRights | null; restricted?: boolean };

const subject = (projectId: string, user: string): AgentSubject => ({
  projectId,
  organizationId: ORG,
  actor: user,
  name: user,
});
const setup = ({ rights = { kind: "member", role: "member" }, restricted = false }: Who = {}) =>
  cacheUsageOffer(db, {
    rights: async () => rights,
    restricted: async () => restricted,
    now: () => NOW,
  });
const read = (projectId = PROJECT, who: Who = {}) =>
  setup(who).read(subject(projectId, who.user ?? "ana"));
const shown = async (projectId = PROJECT, who: Who = {}) =>
  (await read(projectId, who))?.myState === null;

test("a member gets the card with a prompt that asks for the provider's own value", async () => {
  await calls();
  const card = await read();
  assert.ok(card);
  const dto = cardDto(card);
  assert.equal(dto.id, CACHE_USAGE_CARD_ID);
  assert.deepEqual(dto.actions, ["skip"]);
  assert.equal(dto.setup?.id, "cache_usage");
  assert.equal(dto.setup?.progress, undefined, "it is not in the count of the setup");
  assert.match(dto.setup?.prompt ?? "", /gen_ai\.usage\.cache_read\.input_tokens/);
  assert.match(dto.setup?.prompt ?? "", /Never make up a value/);
});

test("the card goes with the first reported value, a zero included", async () => {
  await calls();
  await calls({ count: 1, cached: 0 });
  assert.equal(await shown(), false);
});

test("no card without enough recent calls whose prompt a provider could cache", async () => {
  assert.equal(await shown(), false, "no call");
  await calls({ count: 19 });
  await calls({ count: 50, input: null });
  assert.equal(await shown(), false, "calls without usage do not count");
  await calls({ count: 5, at: "2026-12-01T09:00:00Z" });
  assert.equal(await shown(), false, "nor do old calls");
  await calls({ count: 1 });
  assert.equal(await shown(), true);
  await calls({ count: 200, input: 500 });
  assert.equal(await shown(), false, "short prompts");
});

test("embeddings and calls dated ahead of now neither show the card nor hide it", async () => {
  await calls({ output: 0, model: "text-embedding-3-small" });
  await calls({ output: 1, model: "google/Gemini-Embedding-001" });
  assert.equal(await shown(), false, "an embeddings request has no prompt cache");
  await calls({ at: "2026-12-18T11:00:00Z" });
  assert.equal(await shown(), false, "an hour ahead");
  await calls({ output: 0, model: "gpt-6" });
  await calls({ count: 1, cached: 0, output: 0, model: "text-embedding-3-small" });
  await calls({ count: 1, cached: 0, at: "2026-12-18T11:00:00Z" });
  assert.equal(await shown(), true);
});

test("a key of the project gets the card; a sample project and a support session do not", async () => {
  await calls();
  await calls({}, SAMPLE);
  assert.equal(await shown(), true);
  assert.equal(await shown(SAMPLE), false);
  assert.equal(await shown(PROJECT, { rights: { kind: "api-key", scopes: [] } }), true);
  assert.equal(await shown(PROJECT, { rights: null }), false);
  assert.equal(await shown(PROJECT, { restricted: true }), false);
});

test("a dismiss lasts for that member in that project only", async () => {
  await calls();
  await calls({}, SECOND);
  await setup().dismiss(subject(PROJECT, "ana"));
  await setup().dismiss(subject(PROJECT, "ana"));
  assert.equal((await read())?.myState?.status, "skipped");
  assert.equal(await shown(SECOND), true, "another project");
  assert.equal(await shown(PROJECT, { user: "ben" }), true, "another member");
});
