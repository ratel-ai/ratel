import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveProjectFromBearer } from "@/lib/platform/api-key-bearer";
import { apiKeyPolicy } from "@/lib/platform/api-keys/policy";
import { BEARER_ROUTE_SCOPES } from "@/lib/platform/api-keys/routes";
import { type ApiKeyScope, resolveScopeChoice } from "@/lib/platform/api-keys/scopes";
import type { SandboxRun, SandboxVersionSummary } from "@/lib/views/sandboxes";
import { createDrizzleBaselineStore } from "../adapters/drizzle-baseline-store";
import { createDrizzleCaseStore } from "../adapters/drizzle-case-store";
import { createDrizzleDatasetStore } from "../adapters/drizzle-dataset-store";
import { createDrizzleEvalStore } from "../adapters/drizzle-eval-store";
import { createDrizzleExperimentStore } from "../adapters/drizzle-experiment-store";
import type { ExperimentDeps } from "../experiments";
import { handleGetByKey, handleStartByKey } from "../experiments-api";
import { liftSkillFile } from "../lift-recipe";
import type { TraceSource } from "../ports/trace-source";
import {
  handleAddRowsByKey,
  handleCreateDatasetByKey,
  handleCreateEvalByKey,
  handleDatasetByKey,
  handleDatasetsByKey,
  handleEvalByKey,
  handleEvalsOverviewByKey,
  handleSetupGuideByKey,
  handleStartEachByKey,
  handleStartEvalRunByKey,
  type RunsApiDeps,
} from "../runs-api";
import {
  createEvalsDb,
  fakeLibrary,
  fakeTraceSource,
  NO_REFUND,
  ORGANIZATION_ID,
  OTHER_PROJECT_ID,
  PROJECT_ID,
} from "./support";

const SUPPORT: SandboxVersionSummary = {
  id: "66666666-6666-4666-8666-666666666661",
  projectId: PROJECT_ID,
  sandboxId: "77777777-7777-4777-8777-777777777771",
  name: "support-demo",
  git: { commit: "a".repeat(40), dirty: false },
  status: "ready",
  createdAt: new Date(),
  tools: [],
  params: [
    { name: "model", type: "string", default: null, description: null, options: [] },
    { name: "depth", type: "number", default: 1, description: null, options: [] },
  ],
};
const BILLING: SandboxVersionSummary = {
  ...SUPPORT,
  id: "66666666-6666-4666-8666-666666666662",
  sandboxId: "77777777-7777-4777-8777-777777777772",
  name: "billing",
  params: SUPPORT.params.map((param) =>
    param.name === "depth" ? { ...param, default: 2 } : param,
  ),
};
const SANDBOX_RUN = "88888888-8888-4888-8888-888888888888";

async function setup(traces: TraceSource = fakeTraceSource()) {
  const { db, client } = await createEvalsDb();
  const evals = createDrizzleEvalStore(db);
  const datasets = createDrizzleDatasetStore(db);
  const baselines = createDrizzleBaselineStore(db);
  const experiments = createDrizzleExperimentStore(db);
  const advanced: string[] = [];
  const engine: ExperimentDeps = {
    cases: createDrizzleCaseStore(db),
    evals,
    datasets,
    traces,
    library: fakeLibrary(),
    experiments,
    sandboxes: {
      enabled: async () => true,
      listVersions: async () => [SUPPORT, BILLING],
      getVersion: async (_, id) => [SUPPORT, BILLING].find((one) => one.id === id) ?? null,
      startRun: async () => {
        throw new Error("no trial starts here");
      },
      getRun: async (projectId, id) =>
        projectId === PROJECT_ID && id === SANDBOX_RUN
          ? ({
              id,
              request: { input: { message: "from the playground" } },
            } as unknown as SandboxRun)
          : null,
    },
    judge: {} as ExperimentDeps["judge"],
    now: () => new Date(),
  };
  const deps = (over: Partial<RunsApiDeps> = {}): RunsApiDeps => ({
    experiments: () => engine,
    advance: ({ id }) => void advanced.push(id),
    track: async () => {},
    publicUrl: (path) => `https://ratel.test${path}`,
    baseline: async () => null,
    offForAll: () => false,
    authenticate: async () =>
      ({ ok: true, projectId: PROJECT_ID, apiKeyId: "k1", policy: apiKeyPolicy(["*"]) }) as Awaited<
        ReturnType<RunsApiDeps["authenticate"]>
      >,
    enabled: async () => true,
    organizationIdOf: async () => ORGANIZATION_ID,
    catalog: () => ({ evals, datasets, baselines }),
    ...over,
  });
  return { db, client, deps, advanced, experiments };
}

const post = (body: unknown) =>
  new Request("http://x", { method: "POST", body: JSON.stringify(body) });

async function json(response: Promise<Response>) {
  const answer = await response;
  return { status: answer.status, body: await answer.json() };
}

test("a key creates a dataset with value rows and a sandbox run row, an eval on it, and reads both", async () => {
  const { deps } = await setup();
  const dataset = await json(
    handleCreateDatasetByKey(
      post({
        name: "Refund asks",
        rows: [
          { kind: "values", name: "typed", values: { order: "A1" }, expectedOutput: "No." },
          { kind: "sandbox_run", name: "from a run", sandboxRunId: SANDBOX_RUN },
        ],
      }),
      deps(),
    ),
  );
  assert.equal(dataset.status, 201);
  assert.equal(dataset.body.rows, 2);
  const made = await json(
    handleCreateEvalByKey(
      post({
        name: "Refunds",
        dataset: "Refund asks",
        sandboxName: "support-demo",
        matrix: { model: ["small", "large"] },
        scorers: [
          NO_REFUND,
          {
            id: "tool",
            name: "Tool was called",
            gating: false,
            ref: { source: "predefined", key: "expected_tool", settings: { tool: "lookup" } },
          },
        ],
      }),
      deps(),
    ),
  );
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.body.eval.datasetId, dataset.body.dataset.datasetId);
  assert.deepEqual(
    made.body.eval.scorers.map(({ source }: { source: string }) => source),
    ["eval", "predefined"],
  );
  const read = await json(handleDatasetByKey("Refund asks", deps()));
  assert.deepEqual(
    read.body.rows.map(({ name, kind }: { name: string; kind: string }) => [name, kind]).sort(),
    [
      ["from a run", "values"],
      ["typed", "values"],
    ],
  );
  assert.ok(!JSON.stringify(read.body).includes("from the playground"));
  const list = await json(handleDatasetsByKey(deps()));
  assert.deepEqual(list.body.datasets[0].evals, [
    { evalId: made.body.eval.evalId, name: "Refunds" },
  ]);
  assert.equal(list.body.datasets[0].rows, 2);
  const more = await json(
    handleAddRowsByKey(
      post({ rows: [{ kind: "values", name: "third", values: { order: "C3" } }] }),
      dataset.body.dataset.datasetId,
      deps(),
    ),
  );
  assert.equal(more.status, 201);
});

test("a key starts a run of one eval with a matrix, and reads it with its eval, variants and run score", async () => {
  const { deps, advanced } = await setup();
  await json(
    handleCreateDatasetByKey(
      post({ name: "Asks", rows: [{ kind: "values", name: "a", values: { x: 1 } }] }),
      deps(),
    ),
  );
  await json(
    handleCreateEvalByKey(post({ name: "Refunds", dataset: "Asks", scorers: [NO_REFUND] }), deps()),
  );
  const started = await json(
    handleStartEvalRunByKey(
      post({ matrix: { model: ["small", "large"] }, params: { depth: 2 }, trials: 1 }),
      "Refunds",
      deps(),
    ),
  );
  assert.equal(started.status, 201, JSON.stringify(started.body));
  assert.equal(started.body.eval, "Refunds");
  assert.deepEqual(advanced, [started.body.experimentId]);
  const read = await json(handleGetByKey(started.body.experimentId, deps()));
  assert.equal(read.body.evalId, started.body.evalId);
  assert.deepEqual(
    read.body.variants.map(({ params }: { params: object }) => params),
    [{ model: "small" }, { model: "large" }],
  );
  assert.equal(read.body.run.variants.length, 2);
  assert.match(read.body.run.rule, /over all the valid trials of the run/);
  const one = await json(handleEvalByKey("Refunds", deps()));
  assert.equal(one.body.runs[0].experimentId, started.body.experimentId);
  assert.deepEqual(one.body.runs[0].params, { depth: 2 });
  const overview = await json(handleEvalsOverviewByKey(deps()));
  assert.deepEqual(
    overview.body.evals.map(({ name, cases, scorers }: Record<string, unknown>) => [
      name,
      cases,
      scorers,
    ]),
    [["Refunds", 1, 1]],
  );
});

/** An eval with a saved matrix on one row, and the starts of its runs by a key. */
async function withMatrix(
  matrix: Record<string, unknown[]>,
  evals: Record<string, string> = { Refunds: "support-demo" },
) {
  const { deps, experiments } = await setup();
  await json(
    handleCreateDatasetByKey(
      post({ name: "Asks", rows: [{ kind: "values", name: "a", values: { x: 1 } }] }),
      deps(),
    ),
  );
  for (const [name, sandboxName] of Object.entries(evals)) {
    const body = { name, dataset: "Asks", sandboxName, matrix, trials: 1, scorers: [NO_REFUND] };
    const made = await json(handleCreateEvalByKey(post(body), deps()));
    assert.equal(made.status, 201, JSON.stringify(made.body));
  }
  type Started = { eval: string; experimentId: string; note?: string };
  const view = async ({ experimentId, note }: Started) => {
    const run = await experiments.get(PROJECT_ID, experimentId);
    assert.ok(run);
    return { variants: run.variants.map(({ params }) => params), params: run.params, note };
  };
  const one = async (request: Request, name = "Refunds") => {
    const started = await json(handleStartEvalRunByKey(request, name, deps()));
    assert.equal(started.status, 201, JSON.stringify(started.body));
    return view(started.body);
  };
  const each = async (request: Request) => {
    const started = await json(handleStartEachByKey(request, deps()));
    assert.equal(started.status, 201, JSON.stringify(started.body));
    const parts: Started[] = started.body.runs;
    return new Map(
      await Promise.all(parts.map(async (part) => [part.eval, await view(part)] as const)),
    );
  };
  return { deps, one, each };
}

const DEPTH_AND_MODEL = { depth: [1, 2], model: ["small", "large"] };
const ALL_FOUR = [
  { depth: 1, model: "small" },
  { depth: 1, model: "large" },
  { depth: 2, model: "small" },
  { depth: 2, model: "large" },
];

test("a run by a key uses the matrix of its eval, but for what the request names", async () => {
  // `depth` has the default 1, which is not a value of the matrix. `model` has no default.
  const { one, each } = await withMatrix({ depth: [5, 6], model: ["small", "large"] });
  const all = [
    { depth: 5, model: "small" },
    { depth: 5, model: "large" },
    { depth: 6, model: "small" },
    { depth: 6, model: "large" },
  ];
  const models = [{ model: "small" }, { model: "large" }];
  const own = [{ depth: 3 }, { depth: 4 }];
  const kept = "depth: the run uses the matrix of the eval (5, 6), not the default 1.";
  const replaced = "depth: the run uses only 3, not the matrix of the eval (5, 6).";
  const small = "model: the run uses only small, not the matrix of the eval (small, large).";
  type Case = [body: object, variants: object[], note?: string];
  // The CLI names a version id, or `latest` with the sandbox of its ratel.yaml. It sends each
  // default of the ratel.yaml, so a default does not count as named. The note says what the run does.
  const cli: Case[] = [
    [{}, all],
    [{ params: { depth: 1 } }, all, kept],
    [{ params: { depth: 3 } }, models, replaced],
    [{ params: { depth: 3, model: "small" } }, [], `${replaced} ${small}`],
    [{ params: { depth: 1, model: "small" } }, [{ depth: 5 }, { depth: 6 }], `${kept} ${small}`],
    [{ params: { depth: 1 }, matrix: {} }, []],
    [{ params: { depth: 1 }, matrix: { depth: [3, 4] } }, own],
  ];
  // Each other request names what it wants, also a default.
  const direct: Case[] = [
    [{}, all],
    [{ params: { depth: 1 } }, models],
    [{ params: { depth: 3 } }, models],
    [{ params: { depth: 1 }, matrix: {} }, []],
    [{ params: { depth: 1 }, matrix: { depth: [3, 4] } }, own],
  ];
  const clients: Array<[client: object, cases: Case[]]> = [
    [{ sandboxVersion: "latest", sandbox: "support-demo" }, cli],
    [{ sandboxVersion: SUPPORT.id }, cli],
    [{}, direct],
    [{ sandboxVersion: "latest" }, direct],
    [{ sandbox: "support-demo" }, direct],
  ];
  for (const [client, cases] of clients) {
    for (const [body, variants, note] of cases) {
      const request = { ...client, ...body };
      const run = await one(post(request));
      const params = "params" in body ? body.params : {};
      assert.deepEqual([run.variants, run.params], [variants, params], JSON.stringify(request));
      assert.equal(run.note, note, JSON.stringify(request));
      assert.deepEqual((await each(post(request))).get("Refunds"), run, JSON.stringify(request));
    }
  }
});

test("the CLI in the folder of one sandbox: only the defaults of that sandbox do not count as named", async () => {
  // The default of `depth` is 1 in support-demo, and 2 in billing.
  const { one, each } = await withMatrix(DEPTH_AND_MODEL, {
    Refunds: "support-demo",
    Invoices: "billing",
  });
  // The command of the CI template: a version id and the defaults of its ratel.yaml, no `--param`.
  const runs = await each(post({ sandboxVersion: SUPPORT.id, params: { depth: 1 } }));
  assert.deepEqual(runs.get("Refunds")?.variants, ALL_FOUR);
  assert.deepEqual(runs.get("Invoices")?.variants, ALL_FOUR);
  // Both reasons are in the note: another runtime, and a value that does not run.
  assert.match(
    runs.get("Invoices")?.note ?? "",
    /runs on billing.*depth: the run uses the matrix of the eval \(1, 2\), not only the default 1\.$/,
  );
  // `latest` names the sandbox of the ratel.yaml, for each eval and for one eval.
  const latest = { sandboxVersion: "latest", sandbox: "support-demo" };
  const starts = [
    (params: object) => one(post({ ...latest, params }), "Invoices"),
    async (params: object) =>
      (await each(post({ ...latest, params, evals: ["Invoices"] }))).get("Invoices"),
  ];
  for (const start of starts) {
    assert.deepEqual((await start({ depth: 1 }))?.variants, ALL_FOUR);
    // 2 is not in the ratel.yaml of the folder, so a person named it.
    const named = await start({ depth: 2 });
    assert.deepEqual(named?.variants, [{ model: "small" }, { model: "large" }]);
    assert.match(
      named?.note ?? "",
      /^depth: the run uses only 2, not the matrix of the eval \(1, 2\)\.$/,
    );
  }
});

test("a default of the local ratel.yaml that is not the one of the version replaces the matrix, and the note says so", async () => {
  // A pull request changed the default of `depth` to 2. `latest` is still the version with 1.
  const { one, each } = await withMatrix({ depth: [5, 6] });
  const cli = { sandboxVersion: "latest", sandbox: "support-demo", params: { depth: 2 } };
  for (const run of [await one(post(cli)), (await each(post(cli))).get("Refunds")]) {
    assert.deepEqual([run?.variants, run?.params], [[], { depth: 2 }]);
    assert.equal(run?.note, "depth: the run uses only 2, not the matrix of the eval (5, 6).");
  }
});

test("a run that its matrix makes impossible is refused with the size and the matrix that caused it", async () => {
  const { deps } = await withMatrix({ depth: Array.from({ length: 12 }, (_, n) => n) });
  const refused = async (body: object) => {
    const answer = await json(handleStartEvalRunByKey(post(body), "Refunds", deps()));
    return [answer.status, answer.body.error, answer.body.message];
  };
  const rows = Array.from({ length: 20 }, (_, n) => ({
    kind: "values",
    name: `row ${n}`,
    values: { x: n },
  }));
  assert.deepEqual(await refused({ rows, trials: 20 }), [
    413,
    "too_many_trials",
    "The run has 5040 trials: 21 rows × 12 variants × 20 trials. A run has at most 5000. Use fewer trials, fewer rows or fewer values in the matrix of the eval.",
  ]);
  const own = await refused({ rows, trials: 20, matrix: { depth: [...Array(12).keys()] } });
  assert.match(own[2], /fewer values in the matrix\.$/);
});

test("a start of each eval gives one part for each eval, and a version of another sandbox does not apply", async () => {
  const { deps } = await setup();
  await json(
    handleCreateDatasetByKey(
      post({ name: "Asks", rows: [{ kind: "values", name: "a", values: { x: 1 } }] }),
      deps(),
    ),
  );
  for (const [name, sandboxName] of [
    ["Refunds", "support-demo"],
    ["Invoices", "billing"],
  ]) {
    await json(
      handleCreateEvalByKey(
        post({ name, dataset: "Asks", sandboxName, scorers: [NO_REFUND] }),
        deps(),
      ),
    );
  }
  await json(handleCreateEvalByKey(post({ name: "Empty", scorers: [NO_REFUND] }), deps()));
  const each = await json(handleStartEachByKey(post({ sandboxVersion: SUPPORT.id }), deps()));
  assert.equal(each.status, 201);
  const byName = new Map(each.body.runs.map((part: { eval: string }) => [part.eval, part]));
  assert.ok((byName.get("Refunds") as { experimentId?: string }).experimentId);
  assert.match((byName.get("Invoices") as { note: string }).note, /runs on billing/);
  assert.equal((byName.get("Empty") as { error: string }).error, "no_cases");
  const unknown = await json(handleStartEachByKey(post({ evals: ["Nope"] }), deps()));
  assert.equal(unknown.status, 404);
});

test("a key made with only the evals scopes starts a run of each eval, reads the run, and reads the guide", async () => {
  const { deps } = await setup();
  await json(
    handleCreateDatasetByKey(
      post({ name: "Asks", rows: [{ kind: "values", name: "a", values: { x: 1 } }] }),
      deps(),
    ),
  );
  await json(
    handleCreateEvalByKey(
      post({ name: "Refunds", dataset: "Asks", sandboxName: "support-demo", scorers: [NO_REFUND] }),
      deps(),
    ),
  );
  // What the console's custom picker stores for the two Evals boxes.
  const choice = resolveScopeChoice({ preset: "custom", scopes: ["evals:read", "evals:write"] });
  assert.ok(choice.ok);
  const evalsKey = (route: keyof typeof BEARER_ROUTE_SCOPES) =>
    deps({
      authenticate: authenticate(BEARER_ROUTE_SCOPES[route], {
        projectId: PROJECT_ID,
        scopes: [...choice.scopes],
      }),
    });

  // `ratel eval run`: start each eval, then read the run it started.
  const each = await json(
    handleStartEachByKey(post({ sandboxVersion: SUPPORT.id }), evalsKey("POST /api/v1/evals/runs")),
  );
  assert.equal(each.status, 201);
  const [part] = each.body.runs as Array<{ eval: string; experimentId?: string }>;
  assert.equal(part?.eval, "Refunds");
  assert.ok(part?.experimentId);
  const read = await handleGetByKey(
    part.experimentId,
    evalsKey("GET /api/v1/evals/experiments/[experimentId]"),
  );
  assert.equal(read.status, 200);

  const guide = await handleSetupGuideByKey(evalsKey("GET /api/v1/evals/setup-guide"));
  assert.equal(guide.status, 200);
  assert.match(guide.headers.get("content-type") ?? "", /text\/markdown/);
  assert.ok((await guide.text()).length > 0);

  // The lift skill file that `ratel init` writes, from the same route; an unknown skill is a 404.
  const skill = await handleSetupGuideByKey(
    evalsKey("GET /api/v1/evals/setup-guide"),
    "ratel-lift",
  );
  assert.equal(skill.status, 200);
  assert.match(skill.headers.get("content-type") ?? "", /text\/markdown/);
  assert.equal(await skill.text(), liftSkillFile());
  const unknown = await handleSetupGuideByKey(evalsKey("GET /api/v1/evals/setup-guide"), "nope");
  assert.equal(unknown.status, 404);

  // A key without the evals scopes reads no guide.
  const ingest = deps({
    authenticate: authenticate(BEARER_ROUTE_SCOPES["GET /api/v1/evals/setup-guide"], {
      projectId: PROJECT_ID,
      scopes: ["ingest:traces", "ingest:logs", "ingest:events"],
    }),
  });
  assert.equal((await handleSetupGuideByKey(ingest)).status, 403);
});

test("refusals: a wrong body, an unknown eval or dataset, a matrix over 12, a query dataset with rows", async () => {
  const { deps } = await setup();
  assert.equal((await handleStartEvalRunByKey(post({ trials: 0 }), "Refunds", deps())).status, 400);
  const unknown = await json(handleStartEvalRunByKey(post({}), "Nope", deps()));
  assert.deepEqual([unknown.status, unknown.body.error], [404, "not_found"]);
  assert.equal((await handleEvalByKey("Nope", deps())).status, 404);
  assert.equal((await handleDatasetByKey("Nope", deps())).status, 404);
  const big = await handleCreateEvalByKey(
    post({ name: "Big", matrix: { a: [1, 2, 3, 4], b: [1, 2, 3, 4] } }),
    deps(),
  );
  assert.equal(big.status, 400);
  const query = await json(
    handleCreateDatasetByKey(
      post({
        name: "Q",
        query: { kind: "last_traces" },
        rows: [{ kind: "values", name: "a", values: { x: 1 } }],
      }),
      deps(),
    ),
  );
  assert.equal(query.status, 400);
  await json(
    handleCreateDatasetByKey(
      post({ name: "Last", query: { kind: "last_traces", limit: 10 } }),
      deps(),
    ),
  );
  const added = await json(
    handleAddRowsByKey(
      post({ rows: [{ kind: "values", name: "a", values: { x: 1 } }] }),
      "Last",
      deps(),
    ),
  );
  assert.deepEqual([added.status, added.body.error], [409, "dataset_not_fixed"]);
  assert.equal((await handleCreateDatasetByKey(post({ name: "Last" }), deps())).status, 409);
});

test("a key without content:read cannot start a run that copies trace text: one eval, each eval, the suite", async () => {
  let read = 0;
  const { deps, experiments } = await setup(
    fakeTraceSource({
      lastTurns: async () => ["a1111111-1111-4111-8111-111111111111"],
      loadTurn: async () => {
        read += 1;
        return { ask: "refund A1", messages: [], toolCalls: [], conversation: null };
      },
    }),
  );
  await json(
    handleCreateDatasetByKey(
      post({ name: "Last", query: { kind: "last_traces", limit: 5 } }),
      deps(),
    ),
  );
  await json(
    handleCreateEvalByKey(
      post({ name: "Live", dataset: "Last", sandboxName: "support-demo", scorers: [NO_REFUND] }),
      deps(),
    ),
  );
  await json(
    handleCreateEvalByKey(
      post({ name: "Typed", sandboxName: "billing", scorers: [NO_REFUND] }),
      deps(),
    ),
  );
  await json(
    handleAddRowsByKey(
      post({ rows: [{ kind: "values", name: "a", values: { message: "hi" } }] }),
      "Typed",
      deps(),
    ),
  );
  const as = (route: keyof typeof BEARER_ROUTE_SCOPES, scopes: string[]) =>
    deps({
      authenticate: authenticate(BEARER_ROUTE_SCOPES[route], { projectId: PROJECT_ID, scopes }),
    });
  const one = (scopes: string[], name: string) =>
    json(handleStartEvalRunByKey(post({}), name, as("POST /api/v1/evals/[eval]/runs", scopes)));
  const each = (scopes: string[]) =>
    json(handleStartEachByKey(post({}), as("POST /api/v1/evals/runs", scopes)));
  const suite = (scopes: string[]) =>
    json(
      handleStartByKey(
        post({ sandboxVersion: "latest", evals: ["Live"] }),
        as("POST /api/v1/evals/experiments", scopes),
      ),
    );
  const WRITE = ["evals:write"];

  const closed = await one(WRITE, "Live");
  assert.deepEqual([closed.status, closed.body.error], [403, "no_content_access"]);
  const parts = await each(WRITE);
  const byName = new Map<string, { error?: string; experimentId?: string }>(
    parts.body.runs.map((part: { eval: string }) => [part.eval, part]),
  );
  assert.equal(byName.get("Live")?.error, "no_content_access");
  // A fixed dataset copies no trace text: the same key runs it.
  assert.ok(byName.get("Typed")?.experimentId);
  const ofSuite = await suite(WRITE);
  assert.deepEqual([ofSuite.status, ofSuite.body.error], [403, "no_content_access"]);
  assert.equal(read, 0, "no turn is read for this key");
  assert.equal((await experiments.list(PROJECT_ID, 10)).length, 1);

  const CONTENT = ["evals:write", "content:read"];
  assert.equal((await one(CONTENT, "Live")).status, 201);
  assert.equal((await suite(CONTENT)).status, 201);
});

test("each route needs its scope, answers 404 with the flag off, and shows no data of another project", async () => {
  const { deps } = await setup();
  await json(handleCreateEvalByKey(post({ name: "Refunds", scorers: [NO_REFUND] }), deps()));
  const as = (route: keyof typeof BEARER_ROUTE_SCOPES, scopes: string[], projectId = PROJECT_ID) =>
    deps({ authenticate: authenticate(BEARER_ROUTE_SCOPES[route], { projectId, scopes }) });
  const calls: Array<[keyof typeof BEARER_ROUTE_SCOPES, (d: RunsApiDeps) => Promise<Response>]> = [
    ["GET /api/v1/evals", (d) => handleEvalsOverviewByKey(d)],
    ["POST /api/v1/evals", (d) => handleCreateEvalByKey(post({ name: "Other" }), d)],
    ["GET /api/v1/evals/[eval]", (d) => handleEvalByKey("Refunds", d)],
    ["POST /api/v1/evals/[eval]/runs", (d) => handleStartEvalRunByKey(post({}), "Refunds", d)],
    ["POST /api/v1/evals/runs", (d) => handleStartEachByKey(post({}), d)],
    ["GET /api/v1/evals/datasets", (d) => handleDatasetsByKey(d)],
    ["POST /api/v1/evals/datasets", (d) => handleCreateDatasetByKey(post({ name: "D" }), d)],
    ["GET /api/v1/evals/datasets/[dataset]", (d) => handleDatasetByKey("Refunds", d)],
    [
      "POST /api/v1/evals/datasets/[dataset]/rows",
      (d) => handleAddRowsByKey(post({ rows: [] }), "Refunds", d),
    ],
  ];
  for (const [route, call] of calls) {
    const scope = BEARER_ROUTE_SCOPES[route];
    const wrong = scope === "evals:read" ? "evals:write" : "evals:read";
    assert.equal((await call(as(route, [wrong]))).status, 403, route);
    assert.notEqual((await call(as(route, [scope]))).status, 403, route);
    for (const off of [{ offForAll: () => true }, { enabled: async () => false }]) {
      assert.equal((await call(deps(off))).status, 404, route);
    }
  }
  const other = await json(
    handleEvalsOverviewByKey(as("GET /api/v1/evals", ["*"], OTHER_PROJECT_ID)),
  );
  assert.deepEqual(other.body.evals, []);
  assert.equal(
    (await handleEvalByKey("Refunds", as("GET /api/v1/evals/[eval]", ["*"], OTHER_PROJECT_ID)))
      .status,
    404,
  );
});

function authenticate(scope: ApiKeyScope, key: { projectId: string; scopes: string[] }) {
  return () =>
    resolveProjectFromBearer(
      new Request("http://x", { headers: { authorization: "Bearer rtl_key" } }),
      scope,
      {
        isDbConfigured: () => true,
        hashApiKey: (plaintext) => plaintext,
        findActiveApiKeyByHash: async () => ({
          id: "99999999-9999-4999-8999-999999999999",
          keyPrefix: "rtl",
          rateLimitPerMinute: null,
          ...key,
        }),
        touchApiKey: async () => {},
      },
    );
}
