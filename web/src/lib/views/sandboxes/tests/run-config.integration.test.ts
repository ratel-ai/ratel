import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { handleAgentConfigPull } from "@/lib/catalog/agent-config/pull-route-handler";
import {
  createPrompt,
  createPromptCandidate,
  publishedConfig,
  publishedRevisions,
} from "@/lib/catalog/agent-config/queries";
import { hashApiKey } from "@/lib/platform/api-keys";
import { authenticateApiKey } from "@/lib/platform/api-keys/authenticate";
import { BEARER_ROUTE_SCOPES } from "@/lib/platform/api-keys/routes";
import { createDrizzleBuildStore } from "../adapters/drizzle-build-store";
import { createDrizzleRunStore } from "../adapters/drizzle-run-store";
import { createDrizzleVersionStore } from "../adapters/drizzle-version-store";
import { configReadsOf, runTokenConfig } from "../run-config";
import { withRunTokens } from "../run-token";
import {
  bundleInfo,
  COMMIT,
  CONFIG,
  createSandboxDb,
  IMAGE,
  OTHER_PROJECT_ID,
  PROJECT_ID,
  tarGz,
} from "./support";

/**
 * #810: the run token of a sandbox run reads its own project's agent config, read-only, while the
 * run lives, with the run's pinned prompt versions; every read is kept on the run.
 */

async function setup() {
  const { db } = await createSandboxDb();
  const versions = createDrizzleVersionStore(db);
  const created = await versions.create(
    {
      projectId: PROJECT_ID,
      apiKeyId: null,
      config: CONFIG,
      image: IMAGE,
      git: { commit: COMMIT, dirty: false },
      bundle: bundleInfo(tarGz([{ name: "a.ts", body: "x" }])),
    },
    async () => ({ ok: true }),
  );
  assert.ok(created.ok);
  const versionId = created.version.id;
  const builds = createDrizzleBuildStore(db);
  await versions.markUploaded(PROJECT_ID, versionId);
  await builds.claim(PROJECT_ID, versionId, new Date());
  const smoke = { ok: true as const, output: 1, durationMs: 1, logs: "" };
  await builds.finish(versionId, { status: "ready", imageRef: "rv", smoke, log: "" }, new Date());

  const live = await createPrompt(
    { projectId: PROJECT_ID, name: "support", text: "Live text.", status: "published" },
    db,
  );
  assert.ok(live.ok);
  const other = await createPrompt(
    { projectId: OTHER_PROJECT_ID, name: "secret", text: "Other project.", status: "published" },
    db,
  );
  assert.ok(other.ok);
  const candidate = await createPromptCandidate(
    PROJECT_ID,
    live.row.id,
    { baseVersion: live.row.version, text: "Candidate text." },
    db,
  );
  assert.ok(candidate.ok);

  const runs = createDrizzleRunStore(db);
  const startRun = async (promptPins: Record<string, string> | null) => {
    const token = `rtl_run_${randomUUID()}`;
    const made = await runs.create(
      {
        id: randomUUID(),
        projectId: PROJECT_ID,
        versionId,
        request: { v: 1, runId: "r", input: null } as never,
        tokenHash: hashApiKey(token),
        traceId: "t",
        timeoutS: 60,
        requestedBy: "user_1",
        promptPins,
      },
      async () => ({ ok: true }),
    );
    assert.ok(made.ok);
    return { token, run: made.run };
  };
  const config = runTokenConfig({
    offForAll: () => false,
    enabled: async () => true,
    runs: () => runs,
    db: () => db,
  });
  const pull = (token: string) =>
    handleAgentConfigPull(
      new Request("https://x/api/v1/agent-config", {
        headers: { authorization: `Bearer ${token}` },
      }),
      {
        scope: BEARER_ROUTE_SCOPES["GET /api/v1/agent-config"],
        isDbConfigured: () => true,
        hashApiKey,
        findActiveApiKeyByHash: async () => null,
        touchApiKey: async () => {},
        publishedRevisions: (projectId) => publishedRevisions(projectId, db),
        publishedConfig: (projectId) => publishedConfig(projectId, db),
        livePlaybook: async () => null,
        runToken: config,
      },
    );
  return { db, runs, startRun, pull, live: live.row, candidate: candidate.row };
}

test("a run token reads the live config of its own project, and the read is kept on the run", async () => {
  const t = await setup();
  const { token, run } = await t.startRun(null);
  const res = await t.pull(token);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(
    body.prompts.map((p: { name: string; text: string }) => [p.name, p.text]),
    [["support", "Live text."]],
    "the other project's prompt is not served",
  );
  const reads = (await configReadsOf([{ id: run.id, promptPins: null }], t.db)).get(run.id);
  assert.equal(reads?.reads.length, 1);
  assert.deepEqual(reads?.reads[0]?.prompts, [
    { name: "support", version: t.live.version, versionId: null, pinned: false },
  ]);
  assert.equal(reads?.warning, null);
});

test("a pinned run gets the candidate; the live prompt does not change", async () => {
  const t = await setup();
  const { token, run } = await t.startRun({ support: t.candidate.id });
  const body = await (await t.pull(token)).json();
  assert.equal(body.prompts[0].text, "Candidate text.");
  const reads = (
    await configReadsOf([{ id: run.id, promptPins: { support: t.candidate.id } }], t.db)
  ).get(run.id);
  assert.equal(reads?.reads[0]?.prompts[0]?.versionId, t.candidate.id);
  assert.equal(reads?.warning, null);
  const plain = await t.startRun(null);
  assert.equal((await (await t.pull(plain.token)).json()).prompts[0].text, "Live text.");
});

test("a pin to another project's prompt version does not resolve", async () => {
  const t = await setup();
  const [foreign] = await t.db
    .execute(`select id from prompt_versions where project_id = '${OTHER_PROJECT_ID}' limit 1`)
    .then((r: { rows: { id: string }[] }) => r.rows);
  const { token, run } = await t.startRun({ secret: foreign?.id ?? "" });
  assert.equal((await t.pull(token)).status, 409);
  const reads = (await configReadsOf([{ id: run.id, promptPins: { secret: "x" } }], t.db)).get(
    run.id,
  );
  assert.equal(reads?.reads[0]?.ok, false);
  assert.match(reads?.warning ?? "", /refused/);
});

test("a pinned run with no read says it used the code fallback", async () => {
  const t = await setup();
  const { run } = await t.startRun({ support: t.candidate.id });
  const reads = (
    await configReadsOf([{ id: run.id, promptPins: { support: t.candidate.id } }], t.db)
  ).get(run.id);
  assert.match(reads?.warning ?? "", /code fallback/);
});

test("the run token reads the agent config only: no other scope, and nothing after the run ends", async () => {
  const t = await setup();
  const { token, run } = await t.startRun(null);
  // Every other bearer route authenticates with the key lookup (ingest adds run tokens for traces):
  // the run token carries no catalog scope there, so it cannot write the catalog.
  const lookup = withRunTokens(async () => null, {
    offForAll: () => false,
    enabled: async () => true,
    runs: () => t.runs,
  });
  for (const scope of ["catalog:read", "catalog:write"] as const) {
    const auth = await authenticateApiKey(`Bearer ${token}`, scope, {
      isDbConfigured: () => true,
      hashApiKey,
      findActiveApiKeyByHash: lookup,
    });
    assert.equal(auth.ok, false, scope);
  }
  await t.runs.finish(run.id, { status: "failed", errorCode: "x", message: "x" }, new Date());
  assert.equal((await t.pull(token)).status, 401, "the run has ended");
});
