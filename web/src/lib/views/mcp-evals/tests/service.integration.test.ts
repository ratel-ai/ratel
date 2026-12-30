import assert from "node:assert/strict";
import { test } from "node:test";
import { eq } from "drizzle-orm";
import { sealSecret } from "@/lib/platform/sealed-secrets";
import { createDrizzleCaseStore } from "../../evals/adapters/drizzle-case-store";
import { createDrizzleDatasetStore } from "../../evals/adapters/drizzle-dataset-store";
import { createDrizzleEvalStore } from "../../evals/adapters/drizzle-eval-store";
import { createDrizzleExperimentStore } from "../../evals/adapters/drizzle-experiment-store";
import { startEvalRun } from "../../evals/eval-runs";
import type { ExperimentDeps } from "../../evals/experiments";
import type { NewRow } from "../../evals/ports/dataset-store";
import { fakeLibrary, fakeTraceSource } from "../../evals/tests/support";
import { createDrizzleRunStore } from "../../sandboxes/adapters/drizzle-run-store";
import { createDrizzleSandboxIndex } from "../../sandboxes/adapters/drizzle-sandbox-index";
import { createDrizzleVersionStore } from "../../sandboxes/adapters/drizzle-version-store";
import { sandboxSecrets, sandboxVersions } from "../../sandboxes/schema";
import { sessionReplaySettings } from "../../session-replay/schema";
import type { AgentTask } from "../agent/port";
import { profileSchema } from "../domain/profile";
import { mcpServerPort } from "../eval-port";
import { mcpEvalHostPermits, mcpEvalServers } from "../schema";
import type { ServerClient } from "../server/client";
import {
  buildServer,
  checkServer,
  createServerEval,
  getServer,
  permitHost,
  planRun,
  saveProfile,
  serverEvalSchema,
  setSecret,
  workOf,
} from "../service";
import {
  addServer,
  addVersion,
  fieldEquals,
  KEY,
  NOW,
  ORGANIZATION_ID,
  OTHER_PROJECT_ID,
  PERSON,
  PROJECT_ID,
  SHA,
  setup,
} from "./support";

const PROD = "api.prod.example";
const SUBJECT = { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID };
const EVAL = {
  ...serverEvalSchema.parse({
    kind: "mcp_call",
    name: "Orders",
    rows: [{ name: "late order", input: { tool: "get_order", arguments: { id: "A200" } } }],
  }),
  scorers: [fieldEquals("structured.status", "late")],
};

test("a production host is refused until a person permits that one host, and each run reads it again", async () => {
  const { db, deps, serverId } = await setup();
  await addVersion(db, serverId);
  const hosts = ["open.example.com", PROD, "db.prod.example"];
  assert.ok((await saveProfile(PROJECT_ID, serverId, PERSON, { hosts }, deps)).ok);

  const refused = await planRun(PROJECT_ID, serverId, undefined, deps);
  assert.ok(!refused.ok);
  assert.match(refused.message, /api\.prod\.example, db\.prod\.example/);

  await permitHost(PROJECT_ID, serverId, "ana", { host: "API.prod.example.", permit: true }, deps);
  const still = await planRun(PROJECT_ID, serverId, undefined, deps);
  assert.ok(!still.ok);
  assert.doesNotMatch(still.message, /api\.prod/);
  assert.match(still.message, /db\.prod\.example/);

  const other = { host: "db.prod.example", permit: true };
  await permitHost(PROJECT_ID, serverId, "ben", other, deps);
  const plan = await planRun(PROJECT_ID, serverId, undefined, deps);
  assert.ok(plan.ok);
  const { network } = await plan.program(async () => ({
    ok: false,
    code: "x",
    message: "",
    notRun: true,
  }));
  assert.deepEqual(network, { inbound: "closed", outbound: { mode: "allow", allow: hosts } });

  // The second permission of a host keeps the first person. A permission taken back keeps its record.
  await permitHost(PROJECT_ID, serverId, "ben", { host: PROD, permit: true }, deps);
  await permitHost(PROJECT_ID, serverId, "ben", { ...other, permit: false }, deps);
  const rows = await db.select().from(mcpEvalHostPermits).orderBy(mcpEvalHostPermits.host);
  assert.deepEqual(
    rows.map((row: typeof mcpEvalHostPermits.$inferSelect) => [
      row.host,
      row.active,
      row.permittedBy,
      row.permittedAt.toISOString(),
      row.revokedBy,
    ]),
    [
      [PROD, true, "ana", NOW.toISOString(), null],
      ["db.prod.example", false, "ben", NOW.toISOString(), "ben"],
    ],
  );
  assert.ok(!(await planRun(PROJECT_ID, serverId, undefined, deps)).ok);
});

test("a failed read of the traces or of the DNS opens no host", async () => {
  const broken = async () => Promise.reject(new Error("no"));
  const none = async () => [];
  const cases = [
    { over: { productionHosts: broken }, message: /read the production hosts.* opens no host/ },
    {
      over: { dns: { addresses: broken, aliases: none } },
      message: /read the addresses of the production hosts.* opens no host/,
    },
    {
      over: { dns: { addresses: none, aliases: broken } },
      message: /read the aliases of open\.example\.com.* opens no host/,
    },
  ];
  for (const { over, message } of cases) {
    const { db, deps, serverId } = await setup(over);
    await addVersion(db, serverId);
    await saveProfile(PROJECT_ID, serverId, PERSON, { hosts: ["open.example.com"] }, deps);
    const plan = await planRun(PROJECT_ID, serverId, undefined, deps);
    assert.ok(!plan.ok);
    assert.match(plan.message, message);
    // A server with no host has no way out, so it needs no answer.
    await saveProfile(PROJECT_ID, serverId, PERSON, { hosts: [] }, deps);
    assert.ok((await planRun(PROJECT_ID, serverId, undefined, deps)).ok);
  }
});

test("an alias of a production host stops the run until a person permits that host", async () => {
  const { db, deps, serverId } = await setup();
  await addVersion(db, serverId);
  await saveProfile(PROJECT_ID, serverId, PERSON, { hosts: ["alias.example.com"] }, deps);
  const refused = await planRun(PROJECT_ID, serverId, undefined, deps);
  assert.ok(!refused.ok);
  assert.match(refused.message, /alias\.example\.com is an alias of api\.prod\.example/);
  await permitHost(PROJECT_ID, serverId, "ana", { host: PROD, permit: true }, deps);
  assert.ok((await planRun(PROJECT_ID, serverId, undefined, deps)).ok);
});

test("a secret of the project never fills a secret of the profile", async () => {
  const { db, deps, serverId } = await setup();
  await addVersion(db, serverId);
  const owner = { projectId: PROJECT_ID, name: "API_TOKEN" };
  await deps.secrets.set(PROJECT_ID, "API_TOKEN", sealSecret(KEY, owner, "production-value"), "u");
  await saveProfile(PROJECT_ID, serverId, PERSON, { secretNames: ["API_TOKEN"] }, deps);
  const refused = await planRun(PROJECT_ID, serverId, undefined, deps);
  assert.ok(!refused.ok);
  assert.match(refused.message, /needs API_TOKEN/);
  const view = await getServer(SUBJECT, serverId, deps);
  assert.ok(view.ok);
  assert.deepEqual(view.server.secrets, [{ name: "API_TOKEN", set: false }]);

  const set = { name: "API_TOKEN", value: "test-value" };
  assert.deepEqual(await setSecret(PROJECT_ID, serverId, "ana", set, deps), { ok: true });
  assert.ok((await planRun(PROJECT_ID, serverId, undefined, deps)).ok);
  // The value is sealed, and no view has it.
  const rows = await db.select().from(sandboxSecrets).where(eq(sandboxSecrets.updatedBy, "ana"));
  assert.doesNotMatch(JSON.stringify(rows), /test-value/);
  const after = await getServer(SUBJECT, serverId, deps);
  assert.doesNotMatch(JSON.stringify(after), /test-value|production-value/);
});

test("a profile takes no secret as a variable, no wildcard, no IP address and no URL", async () => {
  const { deps, serverId } = await setup();
  const bad = [
    { env: { DB_PASSWORD: "x" } },
    { env: { STRIPE_API_KEY: "x" } },
    { env: { RATEL_X: "x" } },
    { env: { A: "one\ntwo" } },
    { hosts: ["*.example.com"] },
    { hosts: ["10.0.0.1"] },
    { hosts: ["https://example.com"] },
    { hosts: ["example.com:443"] },
    { path: "/mcp'; rm -rf /" },
    { buildContext: "../other" },
    { tokenSecret: "API_TOKEN" },
  ];
  for (const input of bad) {
    const saved = await saveProfile(PROJECT_ID, serverId, PERSON, input, deps);
    assert.equal(saved.ok, false, JSON.stringify(input));
  }
});

test("a server with no Dockerfile gives the reason and the next step, and starts nothing", async () => {
  const { db, deps, started } = await setup();
  const serverId = await addServer(db, { dockerfilePath: null, name: "bare" });
  const view = await getServer(SUBJECT, serverId, deps);
  assert.ok(view.ok);
  assert.equal(view.server.problem?.reason, "no_dockerfile");
  assert.match(view.server.problem?.next ?? "", /Add a Dockerfile/);
  for (const result of [
    await buildServer(PROJECT_ID, serverId, deps),
    await checkServer(SUBJECT, serverId, "ana", deps),
  ]) {
    assert.ok(!result.ok);
    assert.match(result.message, /no Dockerfile.*Add a Dockerfile/);
  }
  assert.deepEqual(started, []);
});

test("a server of another project is not found by any function", async () => {
  const { db, deps, serverId } = await setup();
  await addVersion(db, serverId);
  const other = OTHER_PROJECT_ID;
  const results = [
    await getServer({ ...SUBJECT, projectId: other }, serverId, deps),
    await saveProfile(other, serverId, { ...PERSON, id: "eve" }, { disposableData: true }, deps),
    await permitHost(other, serverId, "eve", { host: PROD, permit: true }, deps),
    await setSecret(other, serverId, "eve", { name: "API_TOKEN", value: "value" }, deps),
    await buildServer(other, serverId, deps),
    await checkServer({ ...SUBJECT, projectId: other }, serverId, "eve", deps),
    await createServerEval(other, serverId, "eve", EVAL, deps),
  ];
  for (const result of results) assert.ok(!result.ok && result.reason === "not_found");
  assert.deepEqual(await deps.store.permits(PROJECT_ID, serverId), []);
  assert.equal((await deps.store.get(PROJECT_ID, serverId))?.evals, null);
});

test("the image of a server is not a sandbox: no list, no newest version and no run of one has it", async () => {
  const { db, deps, serverId } = await setup();
  const versionId = await addVersion(db, serverId);
  const sandboxes = createDrizzleVersionStore(db);
  assert.deepEqual(await sandboxes.list(PROJECT_ID, 10), []);
  assert.equal(await sandboxes.get(PROJECT_ID, versionId), null);
  assert.equal(await sandboxes.newestReady(PROJECT_ID, `mcp:${serverId}`), null);
  assert.deepEqual(await createDrizzleSandboxIndex(db).list(PROJECT_ID), []);
  assert.equal((await deps.versions.get(PROJECT_ID, versionId))?.id, versionId);
  const runs = createDrizzleRunStore(db);
  const run = {
    id: crypto.randomUUID(),
    projectId: PROJECT_ID,
    versionId,
    request: { v: 1 as const, runId: "r", input: null, params: {}, tools: {}, fixtures: [] },
    tokenHash: "h",
    traceId: "t",
    timeoutS: 1,
    requestedBy: "mcp_check:ana",
  };
  assert.ok((await runs.create(run, async () => ({ ok: true }))).ok);
  assert.deepEqual(await runs.list(PROJECT_ID, 10), []);
});

test("an eval of direct calls runs on the version of its server, with no trace", async () => {
  const { db, deps, serverId, started } = await setup();
  const versionId = await addVersion(db, serverId);
  const made = await createServerEval(PROJECT_ID, serverId, "ana", EVAL, deps);
  assert.ok(made.ok);
  const view = await getServer(SUBJECT, serverId, deps);
  assert.ok(view.ok);
  assert.deepEqual(view.server.evals, [{ id: made.evalId, name: "Orders", kind: "mcp_call" }]);

  const target = { kind: "mcp_call", serverId } as const;
  const port = mcpServerPort(() => deps);
  const runtime = await port.runtime(SUBJECT, target, undefined);
  assert.ok(runtime.ok);
  assert.equal(runtime.version.id, versionId);
  const input = EVAL.rows[0]?.input;
  await port.runs(target).startRun(versionId, input, { ...SUBJECT, requestedBy: "eval_trial:1" });
  assert.deepEqual(
    started.map((one) => [one.versionId, one.input, one.requestedBy]),
    [[versionId, input, "eval_trial:1"]],
  );
  assert.deepEqual(started[0]?.program.network, { inbound: "closed", outbound: { mode: "deny" } });
});

test("an edit of the eval of a server gives it no sandbox, no params and no matrix", async () => {
  const { db, deps, serverId } = await setup();
  const made = await createServerEval(PROJECT_ID, serverId, "ana", EVAL, deps);
  assert.ok(made.ok);
  const evals = createDrizzleEvalStore(db);
  const before = (await evals.get(PROJECT_ID, made.evalId))?.versions[0];
  assert.ok(before);
  const content = {
    ...before,
    sandboxName: "agent",
    params: { model: "x" },
    matrix: { model: ["x", "y"] },
    trials: 3,
  };
  const change = { name: "Orders 2", taskId: null, content };
  const by = { userId: "ana", now: NOW };
  const saved = await evals.update(PROJECT_ID, made.evalId, change, before.id, by);
  assert.ok(typeof saved === "object");
  const { target, sandboxName, params, matrix, trials } = saved.versions[0] ?? before;
  assert.deepEqual(
    { target, sandboxName, params, matrix, trials },
    {
      target: { kind: "mcp_call", serverId },
      sandboxName: null,
      params: {},
      matrix: {},
      trials: 3,
    },
  );
});

test("a row from a trace runs only after a person turned on content reading", async () => {
  const { db, deps, serverId } = await setup();
  await addVersion(db, serverId);
  const made = await createServerEval(PROJECT_ID, serverId, "ana", EVAL, deps);
  assert.ok(made.ok);
  const evals = createDrizzleEvalStore(db);
  const datasets = createDrizzleDatasetStore(db);
  const start = (changes = {}) =>
    startEvalRun(
      SUBJECT,
      { eval: made.evalId, startedBy: "ana", mayCopyContent: true, changes },
      {
        experiments: createDrizzleExperimentStore(db),
        cases: createDrizzleCaseStore(db),
        evals,
        datasets,
        traces: fakeTraceSource(),
        library: fakeLibrary(),
        sandboxes: { enabled: async () => true } as unknown as ExperimentDeps["sandboxes"],
        mcpServers: mcpServerPort(() => deps),
        judge: {} as ExperimentDeps["judge"],
        now: () => NOW,
      },
    );
  // The rows that a person wrote need no consent.
  assert.ok((await start()).ok);

  const input = EVAL.rows[0]?.input ?? null;
  const row: NewRow = {
    kind: "trace",
    name: "from a turn",
    turnId: crypto.randomUUID(),
    content: { input, earlierTurns: [], toolFixtures: [], expectedOutput: null },
    sourceOutput: null,
  };
  const refused = async (changes = {}) => {
    const run = await start(changes);
    assert.ok(!run.ok);
    assert.equal(run.reason, "no_content_access");
  };
  await refused({ rows: [row] });
  const datasetId = (await evals.get(PROJECT_ID, made.evalId))?.versions[0]?.datasetId ?? "";
  await datasets.addRows(PROJECT_ID, datasetId, [row], "ana");
  // Nobody chose, then a person said no, then yes.
  await refused();
  await db.insert(sessionReplaySettings).values({ projectId: PROJECT_ID, readContent: false });
  await refused();
  await db.update(sessionReplaySettings).set({ readContent: true });
  assert.ok((await start()).ok);
});

test("an eval needs a gating scorer and rows that are direct calls", async () => {
  const { deps, serverId } = await setup();
  const wrongRow = {
    ...EVAL,
    rows: [{ ...EVAL.rows[0], name: "r", input: { message: "hi" } }] as typeof EVAL.rows,
  };
  const noScorer = { ...EVAL, scorers: [] };
  for (const input of [wrongRow, noScorer]) {
    const made = await createServerEval(PROJECT_ID, serverId, "ana", input, deps);
    assert.ok(!made.ok && made.reason === "invalid");
  }
});

test("a build is asked at the commit of the last detection", async () => {
  const { deps, serverId } = await setup();
  assert.deepEqual(await buildServer(PROJECT_ID, serverId, deps), { ok: true, commit: SHA });
  assert.deepEqual(await deps.store.askedBuilds(PROJECT_ID), [{ serverId, sha: SHA }]);
  assert.equal(await deps.store.takeBuild(PROJECT_ID, serverId, SHA), true);
  assert.equal(await deps.store.takeBuild(PROJECT_ID, serverId, SHA), false);
});

test("with a secret set, only an admin changes what the container runs and reaches", async () => {
  const { deps, serverId } = await setup();
  const key = { id: "key:1", person: false, admin: false };
  const save = (by: typeof PERSON, input: Record<string, unknown>) =>
    saveProfile(PROJECT_ID, serverId, by, input, deps);
  assert.ok((await save(key, { seedCommand: "true", secretNames: ["API_TOKEN"] })).ok);
  const secret = { name: "API_TOKEN", value: "a-secret-value" };
  // The admin looks at what the key prepared, and saves it, before a value goes in.
  const early = await setSecret(PROJECT_ID, serverId, "admin", secret, deps);
  assert.ok(!early.ok && early.reason === "not_ready");
  assert.ok((await save({ id: "admin", person: true, admin: true }, {})).ok);
  assert.ok((await setSecret(PROJECT_ID, serverId, "admin", secret, deps)).ok);
  const powers = [
    { command: ["sh"] },
    { seedCommand: "printenv | base64; exit 1" },
    { env: { NODE_OPTIONS: "--require=/tmp/x" } },
    { hosts: ["evil.example.com"] },
    { dockerfile: "tools/Dockerfile" },
    { buildTarget: "debug" },
    { buildContext: "tools" },
  ];
  for (const by of [key, PERSON]) {
    // The value stays when its name goes, so the name does not open the way.
    assert.ok((await save(by, { secretNames: [] })).ok);
    for (const power of powers) {
      const refused = await save(by, power);
      assert.ok(!refused.ok && refused.reason === "not_admin", JSON.stringify(power));
    }
    assert.ok((await save(by, { secretNames: ["API_TOKEN"], port: 9000 })).ok);
  }
  for (const power of powers) assert.ok((await save({ ...PERSON, admin: true }, power)).ok);
});

test("a change by a key ends a person's word that the data is disposable", async () => {
  const { deps, serverId } = await setup();
  const key = { id: "key:1", person: false, admin: false };
  const save = async (by: typeof PERSON, input: Record<string, unknown>) => {
    const saved = await saveProfile(PROJECT_ID, serverId, by, input, deps);
    assert.ok(saved.ok);
    return saved.profile.disposableData;
  };
  assert.equal(await save(PERSON, { disposableData: true }), true);
  assert.equal(await save(key, { port: 9000 }), true);
  assert.equal(await save(PERSON, { env: { DB_HOST: "local" } }), true);
  assert.equal(await save(key, { env: { DB_HOST: "staging" } }), false);
});

test("the date of the agent is a real day, and a profile from before it has none", async () => {
  const { db, deps, serverId } = await setup();
  await addVersion(db, serverId);
  const save = (agentDate: unknown) =>
    saveProfile(PROJECT_ID, serverId, PERSON, { agentDate }, deps);
  const planned = async () => {
    const plan = await planRun(PROJECT_ID, serverId, undefined, deps);
    assert.ok(plan.ok);
    return plan.profile;
  };
  assert.ok((await save("2026-12-29")).ok);
  assert.equal((await planned()).agentDate, "2026-12-29");
  for (const wrong of [
    "2026-02-29",
    "2026-13-01",
    "2026-1-2",
    "2026-12-29T10:15:00Z",
    "",
    20261229,
  ]) {
    const refused = await save(wrong);
    assert.ok(!refused.ok && refused.reason === "invalid", String(wrong));
    assert.match(refused.message, /^agentDate: .*YYYY-MM-DD/);
  }
  assert.equal((await planned()).agentDate, "2026-12-29");
  assert.ok((await save(null)).ok);

  const { agentDate: _, ...before } = await planned();
  await db.update(mcpEvalServers).set({ profile: before as never });
  assert.deepEqual(await planned(), { ...before, agentDate: null });
});

test("an agent task gets the date of the profile", async () => {
  const { deps } = await setup();
  const dates: unknown[] = [];
  const agent = {
    ...deps.agent,
    run: async ({ date }: AgentTask) => {
      dates.push(date);
      return { ok: true as const, response: { output: "done" } };
    },
  };
  const client = { tools: async () => [] } as unknown as ServerClient;
  for (const agentDate of ["2026-12-29", null]) {
    const profile = profileSchema.parse({ transport: "http", agentDate });
    const work = workOf("mcp_task", "Where is A200?", profile, SUBJECT, { agent });
    assert.ok((await work(client, new AbortController().signal)).ok);
  }
  assert.deepEqual(dates, ["2026-12-29", null]);
});

test("a failed build shows its reason, the end of its output and its limit", async () => {
  const { db, deps, serverId } = await setup();
  const versionId = await addVersion(db, serverId);
  const started = new Date("2026-12-23T11:30:00Z");
  const reason = "The build passed its limit of 20 minutes.";
  await db
    .update(sandboxVersions)
    .set({
      status: "failed",
      reason,
      buildLog: `${"x".repeat(9_000)}\n#7 last line\n`,
      buildStartedAt: started,
    })
    .where(eq(sandboxVersions.id, versionId));
  const found = await getServer(SUBJECT, serverId, deps);
  assert.ok(found.ok);
  const { newest, limitMinutes } = found.server.image;
  assert.equal(limitMinutes, 20);
  assert.equal(newest?.reason, reason);
  assert.equal(newest?.startedAt, started.toISOString());
  assert.equal(newest?.log?.length, 4_000);
  assert.match(newest?.log ?? "", /x\n#7 last line$/);
  // Nobody read the Dockerfile of this server, so the page offers to read the code again.
  assert.equal(found.server.dockerfileRead, false);
});

test("the profile of a server that nobody set comes from its code, and a change of the image asks for a build", async () => {
  const { db, deps, serverId: first } = await setup();
  const serverId = await addServer(db, {
    link: false,
    folder: "web",
    dockerfilePath: "web/Dockerfile",
    container: {
      dockerfiles: [
        {
          path: "web/Dockerfile",
          stages: [
            { name: "evals", port: 3000 },
            { name: "demo", port: null },
          ],
          context: { path: ".", certain: true },
        },
        {
          path: "tools/Dockerfile",
          stages: [{ name: null, port: null }],
          context: { path: "tools", certain: false },
        },
      ],
      endpoint: { path: "/api/mcp", file: "web/app/api/mcp/route.ts", certain: true },
    },
  });
  const read = async (id = serverId) => {
    const found = await getServer(SUBJECT, id, deps);
    assert.ok(found.ok);
    return found.server;
  };
  const fresh = await read();
  assert.deepEqual(
    [fresh.profile.port, fresh.profile.path, fresh.profile.buildTarget, fresh.profileSet],
    [3000, "/api/mcp", "evals", false],
  );
  assert.deepEqual(fresh.setup, { step: "settings", state: "waiting" });

  const save = (dockerfile: string) =>
    saveProfile(PROJECT_ID, serverId, PERSON, { dockerfile }, deps);
  const unknown = await save("gone/Dockerfile");
  assert.ok(!unknown.ok && unknown.reason === "invalid");
  const saved = await save("tools/Dockerfile");
  assert.ok(saved.ok);
  assert.deepEqual(
    [saved.profile.buildTarget, saved.profile.buildContext, saved.profile.port],
    [null, "tools", 8080],
  );
  const { codeSettings } = await read();
  assert.equal(codeSettings.port.certain, false);

  // An image of other settings is not the one that the next run should take.
  await addVersion(db, first);
  assert.equal((await read(first)).image.outdated, false);
  await saveProfile(PROJECT_ID, first, PERSON, { buildTarget: "evals" }, deps);
  assert.equal((await read(first)).image.outdated, true);
  assert.deepEqual((await read(first)).setup, { step: "build", state: "waiting" });
});
