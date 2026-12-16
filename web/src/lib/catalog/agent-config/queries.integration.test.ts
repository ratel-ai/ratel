import assert from "node:assert/strict";
import { test } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/lib/platform/db/tables";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import {
  type AgentConfigDb,
  countLiveModels,
  countLivePrompts,
  createModel,
  createPrompt,
  createPromptCandidate,
  getModel,
  getPrompt,
  listModels,
  listPrompts,
  listPromptVersions,
  promptMatchCandidates,
  promptTimelines,
  publishedConfig,
  publishedRevisions,
  publishPromptVersion,
  setModelStatus,
  setPromptStatus,
  updateModel,
  updatePrompt,
} from "./queries";
import { configVersionOf } from "./wire";

/** The agent-config queries against a real in-process Postgres: the partial unique index, the version CAS and the published set. */

const ORG_ID = "22222222-2222-4222-8222-222222222222";
const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_PROJECT_ID = "33333333-3333-4333-8333-333333333333";

async function setup(): Promise<AgentConfigDb> {
  const client = await createMigratedPGlite();
  await client.exec(
    `insert into organizations (id, name, slug) values ('${ORG_ID}', 'Acme', 'acme');
     insert into projects (id, organization_id, name, slug) values
       ('${PROJECT_ID}', '${ORG_ID}', 'P', 'p'),
       ('${OTHER_PROJECT_ID}', '${ORG_ID}', 'Q', 'q');`,
  );
  return drizzle(client, { schema }) as unknown as AgentConfigDb;
}

const PROMPT = { projectId: PROJECT_ID, name: "support-agent", text: "Hi {{customer}}." };
const MODEL = {
  projectId: PROJECT_ID,
  name: "support-agent",
  provider: "anthropic",
  model: "claude-opus-5-5",
  settings: { temperature: 0.2 },
};

test("a draft prompt is listed but not served; publishing serves it and moves the config version", async () => {
  const db = await setup();
  const created = await createPrompt(PROMPT, db);
  assert.ok(created.ok);
  assert.equal(created.row.status, "draft");
  assert.equal(created.row.version, 1);
  assert.equal((await listPrompts(PROJECT_ID, {}, db)).length, 1);
  assert.deepEqual(await publishedConfig(PROJECT_ID, db), {
    prompts: [],
    models: [],
    revisions: [],
  });
  const before = configVersionOf(await publishedRevisions(PROJECT_ID, db)).hex;

  const published = await setPromptStatus(PROJECT_ID, created.row.id, "published", {}, db);
  assert.ok(published.ok);
  assert.equal(published.row.version, 2);
  assert.ok(published.row.publishedAt);
  const config = await publishedConfig(PROJECT_ID, db);
  assert.deepEqual(config.prompts, [
    {
      id: "support-agent",
      name: "support-agent",
      description: "",
      text: "Hi {{customer}}.",
      variables: ["customer"],
      version: 2,
    },
  ]);
  const after = configVersionOf(await publishedRevisions(PROJECT_ID, db)).hex;
  assert.notEqual(after, before);
  // The body's revisions and the cheap read agree on the version.
  assert.equal(configVersionOf(config.revisions).hex, after);
});

test("an edit under a stale version is refused; under the current one it lands and bumps it", async () => {
  const db = await setup();
  const created = await createPrompt(PROMPT, db);
  assert.ok(created.ok);
  const first = await updatePrompt(PROJECT_ID, created.row.id, 1, { text: "Hello." }, db);
  assert.ok(first.ok);
  assert.equal(first.row.version, 2);
  assert.equal(first.row.text, "Hello.");
  const stale = await updatePrompt(PROJECT_ID, created.row.id, 1, { text: "Again." }, db);
  assert.deepEqual(stale, { ok: false, reason: "version_conflict" });
  const unguarded = await updatePrompt(PROJECT_ID, created.row.id, undefined, { text: "Yes." }, db);
  assert.ok(unguarded.ok);
  assert.equal(unguarded.row.version, 3);
});

test("a live name is unique in a project; archiving frees it; another project may use it", async () => {
  const db = await setup();
  const first = await createPrompt(PROMPT, db);
  assert.ok(first.ok);
  assert.deepEqual(await createPrompt(PROMPT, db), { ok: false, reason: "name_conflict" });
  assert.ok((await createPrompt({ ...PROMPT, projectId: OTHER_PROJECT_ID }, db)).ok);
  const archived = await setPromptStatus(PROJECT_ID, first.row.id, "archived", {}, db);
  assert.ok(archived.ok);
  assert.ok((await createPrompt(PROMPT, db)).ok);
  assert.equal(await countLivePrompts(PROJECT_ID, db), 1);
});

test("a renamed prompt that takes a live name is a name conflict", async () => {
  const db = await setup();
  await createPrompt(PROMPT, db);
  const other = await createPrompt({ ...PROMPT, name: "triage" }, db);
  assert.ok(other.ok);
  assert.deepEqual(
    await updatePrompt(PROJECT_ID, other.row.id, undefined, { name: "support-agent" }, db),
    { ok: false, reason: "name_conflict" },
  );
});

test("another project's id reads as not found", async () => {
  const db = await setup();
  const created = await createPrompt(PROMPT, db);
  assert.ok(created.ok);
  assert.equal(await getPrompt(OTHER_PROJECT_ID, created.row.id, db), null);
  assert.deepEqual(
    await updatePrompt(OTHER_PROJECT_ID, created.row.id, undefined, { text: "x" }, db),
    { ok: false, reason: "not_found" },
  );
  assert.deepEqual(await setPromptStatus(OTHER_PROJECT_ID, created.row.id, "published", {}, db), {
    ok: false,
    reason: "not_found",
  });
});

test("a publish under a stale version is refused", async () => {
  const db = await setup();
  const created = await createPrompt(PROMPT, db);
  assert.ok(created.ok);
  await updatePrompt(PROJECT_ID, created.row.id, undefined, { text: "Newer." }, db);
  assert.deepEqual(
    await setPromptStatus(PROJECT_ID, created.row.id, "published", { expectedVersion: 1 }, db),
    { ok: false, reason: "version_conflict" },
  );
});

test("models follow the same lifecycle, and their settings round-trip", async () => {
  const db = await setup();
  const created = await createModel({ ...MODEL, status: "published" }, db);
  assert.ok(created.ok);
  assert.deepEqual((await getModel(PROJECT_ID, created.row.id, db))?.settings, {
    temperature: 0.2,
  });
  const edited = await updateModel(
    PROJECT_ID,
    created.row.id,
    1,
    { model: "claude-haiku-5-5", settings: { temperature: 0, maxOutputTokens: 1024 } },
    db,
  );
  assert.ok(edited.ok);
  const config = await publishedConfig(PROJECT_ID, db);
  assert.deepEqual(config.models, [
    {
      id: "support-agent",
      name: "support-agent",
      description: "",
      provider: "anthropic",
      model: "claude-haiku-5-5",
      settings: { temperature: 0, maxOutputTokens: 1024 },
      version: 2,
    },
  ]);
  assert.deepEqual(await createModel(MODEL, db), { ok: false, reason: "name_conflict" });
  const archived = await setModelStatus(PROJECT_ID, created.row.id, "archived", {}, db);
  assert.ok(archived.ok);
  assert.deepEqual((await publishedConfig(PROJECT_ID, db)).models, []);
  assert.equal(await countLiveModels(PROJECT_ID, db), 0);
  assert.equal((await listModels(PROJECT_ID, { status: "archived" }, db)).length, 1);
});

test("the published revisions name each served row once, with its kind and counter", async () => {
  const db = await setup();
  const prompt = await createPrompt({ ...PROMPT, status: "published" }, db);
  const model = await createModel({ ...MODEL, status: "published" }, db);
  await createPrompt({ ...PROMPT, name: "draft-only" }, db);
  assert.ok(prompt.ok && model.ok);
  const revisions = await publishedRevisions(PROJECT_ID, db);
  assert.deepEqual(
    [...revisions].sort((a, b) => a.kind.localeCompare(b.kind)),
    [
      { kind: "model", id: model.row.id, version: 1 },
      { kind: "prompt", id: prompt.row.id, version: 1 },
    ],
  );
});

/* — Version history (RTL-2303) ———————————————————————————————————————————————— */

test("every write of a prompt keeps the version it made, with its text and status", async () => {
  const db = await setup();
  const created = await createPrompt(PROMPT, db);
  assert.ok(created.ok);
  await updatePrompt(PROJECT_ID, created.row.id, 1, { text: "Hello." }, db);
  await setPromptStatus(PROJECT_ID, created.row.id, "published", {}, db);
  await setPromptStatus(PROJECT_ID, created.row.id, "archived", {}, db);
  const versions = await listPromptVersions(PROJECT_ID, created.row.id, db);
  assert.deepEqual(
    versions.map((row) => [row.version, row.source, row.status, row.text]),
    [
      [4, "archive", "archived", "Hello."],
      [3, "publish", "published", "Hello."],
      [2, "edit", "draft", "Hello."],
      [1, "create", "draft", "Hi {{customer}}."],
    ],
  );
  assert.ok(versions[1]?.publishedAt);
  assert.equal(versions[0]?.publishedAt, null);
  // A refused write keeps no version.
  await updatePrompt(PROJECT_ID, created.row.id, 1, { text: "Stale." }, db);
  assert.equal((await listPromptVersions(PROJECT_ID, created.row.id, db)).length, 4);
});

test("a candidate is never served; publishing it makes the next version, and only on its base", async () => {
  const db = await setup();
  const created = await createPrompt({ ...PROMPT, status: "published" }, db);
  assert.ok(created.ok);
  const candidate = await createPromptCandidate(
    PROJECT_ID,
    created.row.id,
    { baseVersion: 1, text: "Hi {{customer}}. Never refund twice.", createdBy: "ratel" },
    db,
  );
  assert.ok(candidate.ok);
  assert.equal(candidate.row.version, null);
  assert.equal((await publishedConfig(PROJECT_ID, db)).prompts[0]?.text, "Hi {{customer}}.");

  const published = await publishPromptVersion(
    PROJECT_ID,
    created.row.id,
    { candidateId: candidate.row.id, expectedVersion: 1, actor: "user-1" },
    db,
  );
  assert.ok(published.ok);
  assert.equal(published.row.version, 2);
  assert.equal(published.row.status, "published");
  const served = (await publishedConfig(PROJECT_ID, db)).prompts[0];
  assert.equal(served?.text, "Hi {{customer}}. Never refund twice.");
  assert.equal(served?.version, 2);
  const versions = await listPromptVersions(PROJECT_ID, created.row.id, db);
  // The candidate's own row became version 2: one row per version.
  assert.deepEqual(
    versions.map((row) => [row.id === candidate.row.id, row.version, row.source, row.createdBy]),
    [
      [true, 2, "proposal", "ratel"],
      [false, 1, "create", null],
    ],
  );
  // The version dates from its publish, not from its draft: a run between them used version 1.
  const [timeline] = (await promptTimelines(PROJECT_ID, [created.row.id], db)).filter(
    (row) => row.version === 2,
  );
  assert.ok((timeline?.createdAt.getTime() ?? 0) > candidate.row.createdAt.getTime());
  // Published once: a second publish of the same candidate is refused.
  assert.deepEqual(
    await publishPromptVersion(
      PROJECT_ID,
      created.row.id,
      { candidateId: candidate.row.id, actor: "user-1" },
      db,
    ),
    { ok: false, reason: "not_found" },
  );
});

test("a candidate whose base is no longer live is refused, and the live prompt stays", async () => {
  const db = await setup();
  const created = await createPrompt({ ...PROMPT, status: "published" }, db);
  assert.ok(created.ok);
  const candidate = await createPromptCandidate(
    PROJECT_ID,
    created.row.id,
    { baseVersion: 1, text: "Candidate." },
    db,
  );
  assert.ok(candidate.ok);
  await updatePrompt(PROJECT_ID, created.row.id, undefined, { text: "Edited by hand." }, db);
  assert.deepEqual(
    await publishPromptVersion(
      PROJECT_ID,
      created.row.id,
      { candidateId: candidate.row.id, actor: "user-1" },
      db,
    ),
    { ok: false, reason: "stale_base" },
  );
  assert.equal((await getPrompt(PROJECT_ID, created.row.id, db))?.text, "Edited by hand.");
  // A candidate needs a version that exists.
  assert.deepEqual(
    await createPromptCandidate(PROJECT_ID, created.row.id, { baseVersion: 9, text: "x" }, db),
    { ok: false, reason: "not_found" },
  );
});

test("restore publishes an older version's text as a new version, under the live version's guard", async () => {
  const db = await setup();
  const created = await createPrompt({ ...PROMPT, status: "published" }, db);
  assert.ok(created.ok);
  await updatePrompt(PROJECT_ID, created.row.id, 1, { text: "Worse." }, db);
  assert.deepEqual(
    await publishPromptVersion(
      PROJECT_ID,
      created.row.id,
      { version: 1, expectedVersion: 1, actor: "user-1" },
      db,
    ),
    { ok: false, reason: "version_conflict" },
  );
  const restored = await publishPromptVersion(
    PROJECT_ID,
    created.row.id,
    { version: 1, expectedVersion: 2, actor: "user-1" },
    db,
  );
  assert.ok(restored.ok);
  assert.equal(restored.row.version, 3);
  assert.equal(restored.row.text, "Hi {{customer}}.");
  const [latest] = await listPromptVersions(PROJECT_ID, created.row.id, db);
  assert.deepEqual(
    [latest?.version, latest?.source, latest?.baseVersion, latest?.createdBy],
    [3, "restore", 1, "user-1"],
  );
  assert.deepEqual(
    await publishPromptVersion(PROJECT_ID, created.row.id, { version: 42, actor: "user-1" }, db),
    { ok: false, reason: "not_found" },
  );
  // Another project's prompt is not found.
  assert.deepEqual(
    await publishPromptVersion(OTHER_PROJECT_ID, created.row.id, { version: 1, actor: "u" }, db),
    { ok: false, reason: "not_found" },
  );
});

test("ingest compares a call with each version that went live and each candidate, never a draft", async () => {
  const db = await setup();
  const live = await createPrompt({ ...PROMPT, status: "published" }, db);
  assert.ok(live.ok);
  const candidate = await createPromptCandidate(
    PROJECT_ID,
    live.row.id,
    { baseVersion: 1, text: "Hi {{customer}}. Never refund twice.", createdBy: "ratel" },
    db,
  );
  assert.ok(candidate.ok);
  await createPrompt({ ...PROMPT, name: "draft-only", text: "Never served." }, db);
  await createPrompt({ ...PROMPT, projectId: OTHER_PROJECT_ID, status: "published" }, db);

  const rows = await promptMatchCandidates(PROJECT_ID, db);
  assert.deepEqual(
    rows.map((row) => [row.name, row.version, row.candidateId, row.text]).sort(),
    [
      ["support-agent", 1, null, "Hi {{customer}}."],
      ["support-agent", null, candidate.row.id, "Hi {{customer}}. Never refund twice."],
    ].sort(),
  );
});
