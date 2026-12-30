import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { handleAgentConfigPull } from "@/lib/catalog/agent-config/pull-route-handler";
import {
  getPrompt,
  getPromptVersion,
  listPromptVersions,
  publishedConfig,
  publishedRevisions,
  updatePrompt,
} from "@/lib/catalog/agent-config/queries";
import type { ApiKey } from "@/lib/platform/projects/schema";
import {
  createEvalsDb,
  ORGANIZATION_ID,
  OTHER_PROJECT_ID,
  PROJECT_ID,
} from "@/lib/views/evals/tests/support";
import { insertHarnessRun, livePlaybookOf, storeCandidate, updateHarnessRun } from "../queries";
import { harnessRuns, harnessShipments } from "../schema";
import { livePlaybook, shipHarnessCandidate, shipStatesOf, withdrawPlaybook } from "../ship";
import { BASE_TEXT, seedPrompt } from "./test-support";

const REWRITE = `${BASE_TEXT} Look up the order first.`;

async function setup() {
  const { db } = await createEvalsDb();
  const prompt = await seedPrompt(db);
  /** A run with one candidate of each kind. */
  const run = async (lesson: string, status = "completed") => {
    const live = await getPrompt(PROJECT_ID, prompt.id, db);
    const playbookLive = await livePlaybookOf(PROJECT_ID, db);
    const versions = await listPromptVersions(PROJECT_ID, prompt.id, db);
    const version = versions.find((one) => one.version === live?.version);
    assert.ok(live && version);
    const open = await insertHarnessRun(
      {
        projectId: PROJECT_ID,
        organizationId: ORGANIZATION_ID,
        promptId: prompt.id,
        promptName: "support",
        baseVersionId: version.id,
        baseVersion: live.version,
        baseText: live.text,
        basePlaybook: playbookLive?.playbook ?? null,
        basePlaybookVersion: playbookLive?.version ?? null,
        methods: ["gepa", "ace"],
        seed: "s",
        startedBy: "user-1",
      },
      db,
    );
    const rewrite = await storeCandidate(
      open,
      "gepa",
      { kind: "prompt", text: REWRITE, summary: "" },
      db,
    );
    const items = [{ id: "a", text: lesson, helpful: 1, harmful: 0 }];
    const playbook = await storeCandidate(
      open,
      "ace",
      { kind: "playbook", playbook: { items }, summary: "" },
      db,
    );
    assert.ok(rewrite && playbook);
    return { row: await updateHarnessRun(open.id, { status }, db), rewrite, playbook };
  };
  const ship = (candidateId: string, { projectId = PROJECT_ID, enabled = true } = {}) =>
    shipHarnessCandidate(
      { projectId, candidateId, actor: "user-1" },
      { db, enabled: async () => enabled, now: () => new Date() },
    );
  const withdraw = (candidateId: string, { projectId = PROJECT_ID, enabled = true } = {}) =>
    withdrawPlaybook(
      { projectId, candidateId },
      { db, enabled: async () => enabled, now: () => new Date() },
    );
  /** What an SDK gets from `GET /v1/agent-config`. */
  const pull = async (projectId = PROJECT_ID, offForAll = false) => {
    const response = await handleAgentConfigPull(
      new Request("https://x/v1/agent-config", { headers: { authorization: "Bearer rtl_k" } }),
      {
        scope: "catalog:read",
        isDbConfigured: () => true,
        hashApiKey: (key) => key,
        findActiveApiKeyByHash: async () =>
          ({ id: "k", projectId, scopes: ["*"], rateLimitPerMinute: null }) as ApiKey,
        touchApiKey: async () => undefined,
        publishedRevisions: (id) => publishedRevisions(id, db),
        publishedConfig: (id) => publishedConfig(id, db),
        livePlaybook: (id) => livePlaybook(id, db, () => offForAll),
      },
    );
    assert.equal(response.status, 200);
    return response.json();
  };
  const statesOf = async ({ row, rewrite, playbook }: Awaited<ReturnType<typeof run>>) => {
    const states = await shipStatesOf(row, [rewrite, playbook], db);
    return [rewrite, playbook].map(({ id }) => states.get(id)?.state);
  };
  return { db, prompt, run, ship, withdraw, pull, statesOf };
}

test("an approved prompt candidate becomes the live version through its own prompt_versions row", async () => {
  const t = await setup();
  const run = await t.run("Say the date.");
  assert.deepEqual(await t.statesOf(run), ["ready", "ready"]);
  assert.equal((await t.pull()).prompts[0].text, BASE_TEXT);

  const shipped = await t.ship(run.rewrite.id);
  assert.ok(shipped.ok);
  assert.deepEqual([shipped.shipment.version, shipped.already], [t.prompt.version + 1, false]);
  const version = await getPromptVersion(PROJECT_ID, run.rewrite.promptVersionId ?? "", t.db);
  assert.deepEqual(
    [version?.version, version?.status, version?.source],
    [t.prompt.version + 1, "published", "proposal"],
  );
  assert.equal((await t.pull()).prompts[0].text, REWRITE);
  assert.deepEqual(await t.statesOf(run), ["live", "closed"], "its playbook had the old prompt");

  const again = await t.ship(run.rewrite.id);
  assert.ok(again.ok && again.already);
  assert.equal((await getPrompt(PROJECT_ID, t.prompt.id, t.db))?.version, t.prompt.version + 1);
});

test("a prompt candidate is refused when the live prompt moved, and nothing is written", async () => {
  const t = await setup();
  const run = await t.run("Say the date.");
  const edited = await updatePrompt(
    PROJECT_ID,
    t.prompt.id,
    t.prompt.version,
    { text: "Another text." },
    t.db,
  );
  assert.ok(edited.ok);
  const refused = await t.ship(run.rewrite.id);
  assert.ok(!refused.ok);
  assert.equal(refused.code, "stale");
  assert.equal((await t.db.select().from(harnessShipments)).length, 0);
  assert.deepEqual(await t.statesOf(run), ["closed", "closed"]);
});

test("a candidate does not ship after the other part changed, and the message says why", async () => {
  const t = await setup();
  const [first, second] = [await t.run("Say the date."), await t.run("Say the price.")];
  const refusal = async (candidateId: string) => {
    const refused = await t.ship(candidateId);
    assert.ok(!refused.ok);
    assert.equal(refused.code, "stale");
    return refused.message;
  };
  assert.ok((await t.ship(first.playbook.id)).ok);
  assert.match(await refusal(second.rewrite.id), /live playbook changed.*Start a new run/);
  const state = (await shipStatesOf(second.row, [second.rewrite], t.db)).get(second.rewrite.id);
  assert.deepEqual([state?.state, state?.canShip, state?.changed], ["closed", false, "playbook"]);
  assert.match(state?.reason ?? "", /live playbook changed/);

  const third = await t.run("Say the time.");
  assert.ok((await t.ship(third.rewrite.id)).ok, "a run on what is live now");
  for (const { playbook } of [second, third]) {
    assert.match(await refusal(playbook.id), /live prompt changed.*Start a new run/);
  }
  assert.ok((await t.withdraw(first.playbook.id)).ok);
  assert.match(await refusal(first.playbook.id), /live prompt changed/);
});

test("agent-config has a playbook only after its approval, and only for its project", async () => {
  const t = await setup();
  const run = await t.run("Say the date.");
  assert.equal("playbook" in (await t.pull()), false);
  const shipped = await t.ship(run.playbook.id);
  assert.ok(shipped.ok);
  const { playbook } = await t.pull();
  assert.equal(playbook.version, 1);
  assert.match(playbook.text, /^## Playbook[\s\S]*- Say the date\.\n$/);
  assert.equal("playbook" in (await t.pull(OTHER_PROJECT_ID)), false);
  assert.equal("playbook" in (await t.pull(PROJECT_ID, true)), false);
});

test("a second approval replaces the live playbook, and the first can come back", async () => {
  const t = await setup();
  const [first, second] = [await t.run("Say the date."), await t.run("Say the price.")];
  assert.ok((await t.ship(first.playbook.id)).ok);
  const old = await t.pull();
  assert.ok((await t.ship(second.playbook.id)).ok);
  const now = await t.pull();
  assert.deepEqual([now.playbook.version, /price/.test(now.playbook.text)], [2, true]);
  assert.notEqual(now.configVersion, old.configVersion);
  assert.deepEqual(await t.statesOf(first), ["closed", "ended"]);
  assert.deepEqual(await t.statesOf(second), ["closed", "live"]);

  assert.ok((await t.ship(first.playbook.id)).ok);
  const back = await t.pull();
  assert.deepEqual([back.playbook.version, /date/.test(back.playbook.text)], [3, true]);
});

test("a withdrawn playbook is not served, stays in the history, and can be live again", async () => {
  const t = await setup();
  const run = await t.run("Say the date.");
  const none = await t.pull();
  assert.ok((await t.ship(run.playbook.id)).ok);
  const withdrawn = await t.withdraw(run.playbook.id);
  assert.ok(withdrawn.ok);
  assert.ok(withdrawn.shipment.endedAt);
  const after = await t.pull();
  assert.equal("playbook" in after, false);
  assert.equal(after.configVersion, none.configVersion);
  assert.deepEqual(await t.statesOf(run), ["ready", "ended"]);

  assert.ok((await t.ship(run.playbook.id)).ok);
  assert.equal((await t.pull()).playbook.version, 2);
  const history = (await shipStatesOf(run.row, [run.playbook], t.db)).get(run.playbook.id)?.history;
  assert.deepEqual(
    history?.map(({ version, endedAt }) => [version, endedAt === null]),
    [
      [2, true],
      [1, false],
    ],
  );
});

test("a withdrawal names the live playbook, or it changes nothing", async () => {
  const t = await setup();
  const [first, second] = [await t.run("Say the date."), await t.run("Say the price.")];
  const code = async (result: ReturnType<typeof t.withdraw>) => {
    const answer = await result;
    return answer.ok ? "ok" : answer.code;
  };
  assert.equal(await code(t.withdraw(first.playbook.id)), "not_live");
  assert.ok((await t.ship(first.playbook.id)).ok);
  assert.ok((await t.ship(second.playbook.id)).ok);
  const third = await t.run("Say the time.");
  assert.ok((await t.ship(third.rewrite.id)).ok);
  assert.equal(await code(t.withdraw(first.playbook.id)), "not_live");
  assert.equal(await code(t.withdraw(third.rewrite.id)), "not_live");
  assert.equal(
    await code(t.withdraw(second.playbook.id, { projectId: OTHER_PROJECT_ID })),
    "not_live",
  );
  assert.equal(await code(t.withdraw(second.playbook.id, { enabled: false })), "off");
  assert.match((await t.pull()).playbook.text, /price/);
});

test("an open run, another project and a project without the switch ship nothing", async () => {
  const t = await setup();
  const open = await t.run("Say the date.", "scoring");
  const done = await t.run("Say the date.");
  for (const [result, code] of [
    [await t.ship(open.playbook.id), "not_finished"],
    [await t.ship(done.playbook.id, { projectId: OTHER_PROJECT_ID }), "not_found"],
    [await t.ship(done.playbook.id, { enabled: false }), "off"],
  ] as const) {
    assert.ok(!result.ok);
    assert.equal(result.code, code);
  }
  assert.equal((await t.db.select().from(harnessShipments)).length, 0);
});

test("a candidate that Ratel could not test cannot be approved, and a person can copy it and say that it is live", async () => {
  const t = await setup();
  const one = await t.run("Search again.");
  await t.db
    .update(harnessRuns)
    .set({ outcomeCode: "untested" })
    .where(eq(harnessRuns.id, one.row.id));
  const row = { ...one.row, outcomeCode: "untested" };
  const refused = await t.ship(one.playbook.id);
  assert.ok(!refused.ok && refused.code === "not_tested", JSON.stringify(refused));
  const state = (await shipStatesOf(row, [one.playbook], t.db)).get(one.playbook.id);
  assert.deepEqual([state?.state, state?.canShip, state?.canMark], ["closed", false, true]);
  assert.match(state?.reason ?? "", /could not test this text/);
});
