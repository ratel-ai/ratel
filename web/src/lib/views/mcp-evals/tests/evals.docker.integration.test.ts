import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { createInMemoryUsageLimits } from "@/lib/contracts/usage-limits.fake";
import { createDrizzleCaseStore } from "../../evals/adapters/drizzle-case-store";
import { createDrizzleDatasetStore } from "../../evals/adapters/drizzle-dataset-store";
import { createDrizzleEvalStore } from "../../evals/adapters/drizzle-eval-store";
import { createDrizzleExperimentStore } from "../../evals/adapters/drizzle-experiment-store";
import { startEvalRun } from "../../evals/eval-runs";
import { advanceExperiment, type ExperimentDeps } from "../../evals/experiments";
import { fakeLibrary, fakeTraceSource } from "../../evals/tests/support";
import type { GitHubApp } from "../../repositories/github/port";
import { createDrizzleBuildStore } from "../../sandboxes/adapters/drizzle-build-store";
import { createDrizzleRunStore } from "../../sandboxes/adapters/drizzle-run-store";
import { createDrizzleVersionStore } from "../../sandboxes/adapters/drizzle-version-store";
import { createDrizzleVmStore } from "../../sandboxes/adapters/drizzle-vm-store";
import { createLocalBundleStore } from "../../sandboxes/adapters/local-bundle-store";
import { createLocalDockerProvider } from "../../sandboxes/adapters/local-docker-provider";
import { MAX_PLACES } from "../../sandboxes/domain/places";
import { serverSandboxName } from "../../sandboxes/domain/server-image";
import { type ImageBuildDeps, runImageBuild } from "../../sandboxes/image-build-job";
import type { SandboxProvider } from "../../sandboxes/ports/sandbox-provider";
import { getRun, type RunDeps, startRun } from "../../sandboxes/runs";
import { DOCKER_SKIP, dockerAnswers, tarGz } from "../../sandboxes/tests/support";
import { runServerBuilds } from "../build";
import { mcpServerPort } from "../eval-port";
import {
  buildServer,
  checkServer,
  createServerEval,
  getServer,
  saveProfile,
  serverEvalSchema,
} from "../service";
import { SAMPLE_DOCKERFILE, SAMPLE_SERVER } from "./sample-server";
import { fieldEquals, KEY, ORGANIZATION_ID, PERSON, PROJECT_ID, setup } from "./support";

/**
 * The whole path with nothing replaced but GitHub: the source of a server becomes an image, the
 * check reads its tools, and an eval of direct calls runs real containers and scores them.
 */
const SUBJECT = { organizationId: ORGANIZATION_ID, projectId: PROJECT_ID };
/** As a repository whose last stage is not its server: only the chosen stage answers. */
const DOCKERFILE = `${SAMPLE_DOCKERFILE.replace(/^FROM (\S+)/, "FROM $1 AS evals")}
FROM evals AS demo
ENTRYPOINT ["false"]
`;
const SOURCE = tarGz([
  { name: "acme-orders-aaaaaaa/Dockerfile", body: DOCKERFILE },
  { name: "acme-orders-aaaaaaa/server.mjs", body: SAMPLE_SERVER },
]);

describe("evals of direct calls, end to end", {
  skip: dockerAnswers() ? false : DOCKER_SKIP,
  timeout: 420_000,
}, () => {
  const deployment = `mcpe2e-${randomUUID().slice(0, 8)}`;
  let provider: SandboxProvider;
  let work: string;
  const snapshots: string[] = [];

  before(() => {
    provider = createLocalDockerProvider({ deploymentId: deployment });
    work = mkdtempSync(join(tmpdir(), "ratel-mcp-e2e-"));
  });
  after(async () => {
    for (const { vmRef } of await provider.listVms({})) await provider.deleteVm(vmRef);
    for (const name of snapshots) await provider.deleteSnapshot(name);
    rmSync(work, { recursive: true, force: true });
  });

  test("builds the image, reads the tools, and scores good and bad calls", async () => {
    const pending: Array<Promise<void>> = [];
    const t = await setup();
    const { db, serverId } = t;
    const limits = createInMemoryUsageLimits();
    const versions = createDrizzleVersionStore(db, "mcp_servers");
    const bundles = createLocalBundleStore(work);
    const vms = createDrizzleVmStore(db);
    const runs: RunDeps = {
      runs: createDrizzleRunStore(db),
      vms,
      versions,
      secrets: t.deps.secrets,
      provider,
      limits,
      runsPerVm: MAX_PLACES,
      sealingKey: () => ({ ok: true, key: KEY }),
      callbackUrl: () => "https://ratel.example.com",
      now: () => new Date(),
      background: (run) => void pending.push(run()),
    };
    const deps = {
      ...t.deps,
      now: () => new Date(),
      startRun: (versionId: string, input: unknown, options: Parameters<typeof startRun>[2]) =>
        startRun(versionId, input, options, runs),
      getRun: (projectId: string, runId: string) => getRun(projectId, runId, runs),
    };

    const target = { buildTarget: "evals" };
    assert.ok((await saveProfile(PROJECT_ID, serverId, PERSON, target, deps)).ok);
    assert.ok((await buildServer(PROJECT_ID, serverId, deps)).ok);
    const images: string[] = [];
    const built = await runServerBuilds(PROJECT_ID, {
      store: deps.store,
      app: { downloadTarball: async () => SOURCE } as unknown as GitHubApp,
      versions,
      bundles,
      limits,
      organizationIdOf: async () => ORGANIZATION_ID,
      builtToday: async () => 0,
      queueImage: async (_, versionId) => void images.push(versionId),
      now: () => new Date(),
    });
    assert.deepEqual(built, { built: 1, failed: 0 });
    const imageDeps: ImageBuildDeps = {
      builds: createDrizzleBuildStore(db),
      bundles,
      provider,
      deploymentId: deployment,
      secrets: t.deps.secrets,
      vms,
      limits,
      organizationIdOf: async () => ORGANIZATION_ID,
      callbackUrl: () => "https://ratel.example.com",
      sealingKey: () => ({ ok: true, key: KEY }),
      enabled: async () => true,
      now: () => new Date(),
      every: () => () => undefined,
    };
    const image = await runImageBuild(PROJECT_ID, { versionId: images[0] }, imageDeps);
    const version = await versions.newestReady(PROJECT_ID, serverSandboxName(serverId));
    assert.equal(
      image.status,
      "ready",
      JSON.stringify(await versions.get(PROJECT_ID, images[0] ?? "")),
    );
    snapshots.push(version?.imageRef ?? "");

    assert.ok((await checkServer(SUBJECT, serverId, "ana", deps)).ok);
    await Promise.all(pending.splice(0));
    const view = await getServer(SUBJECT, serverId, deps);
    assert.ok(view.ok);
    assert.equal(view.server.check.state, "done", view.server.check.message ?? "");
    assert.deepEqual(
      view.server.tools.filter(({ readOnly }) => !readOnly).map(({ name }) => name),
      ["refund_order"],
    );

    const row = (name: string, tool: string, args: object) => ({
      name,
      input: { tool, arguments: args },
    });
    const made = await createServerEval(
      PROJECT_ID,
      serverId,
      "ana",
      {
        ...serverEvalSchema.parse({
          kind: "mcp_call",
          name: "Orders",
          rows: [
            row("found", "get_order", { id: "A200" }),
            row("not found", "get_order", { id: "Z" }),
            row("writes", "refund_order", { id: "A100" }),
            row("no such tool", "nope", {}),
          ],
        }),
        scorers: [fieldEquals("isError", "false"), fieldEquals("structured.status", "late")],
      },
      deps,
    );
    assert.ok(made.ok);
    const experiments: ExperimentDeps = {
      experiments: createDrizzleExperimentStore(db),
      cases: createDrizzleCaseStore(db),
      evals: createDrizzleEvalStore(db),
      datasets: createDrizzleDatasetStore(db),
      traces: fakeTraceSource(),
      library: fakeLibrary(),
      sandboxes: { enabled: async () => true } as unknown as ExperimentDeps["sandboxes"],
      mcpServers: mcpServerPort(() => deps),
      judge: {} as ExperimentDeps["judge"],
      now: () => new Date(),
    };
    const score = async () => {
      const run = await startEvalRun(
        SUBJECT,
        { eval: made.evalId, startedBy: "ana", mayCopyContent: false },
        experiments,
      );
      assert.ok(run.ok, JSON.stringify(run));
      for (let step = 0; step < 20; step++) {
        await advanceExperiment(run.experiment, experiments);
        await Promise.all(pending.splice(0));
      }
      const ended = await experiments.experiments.get(PROJECT_ID, run.experiment.id);
      assert.equal(ended?.state, "completed");
      const names = new Map(run.experiment.caseVersions.map((one) => [one.versionId, one.name]));
      const trials = await experiments.experiments.trials(run.experiment.id);
      return new Map(trials.map((one) => [names.get(one.caseVersionId) ?? "", one]));
    };

    const first = await score();
    assert.deepEqual(Object.fromEntries([...first].map(([name, { result }]) => [name, result])), {
      found: "pass",
      "not found": "fail",
      writes: "invalid",
      "no such tool": "fail",
    });
    assert.match(first.get("writes")?.reason ?? "", /does not say readOnlyHint: true/);
    assert.equal(first.get("found")?.traceId, null);

    // The word of a person that the data is disposable lets the tool run: then its check decides.
    await saveProfile(PROJECT_ID, serverId, PERSON, { disposableData: true }, deps);
    const second = await score();
    assert.equal(second.get("writes")?.result, "fail");
    assert.equal(second.get("found")?.result, "pass");
  });
});
