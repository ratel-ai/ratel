import assert from "node:assert/strict";
import { test } from "node:test";
import { type ConfigOverride, resolveConfig } from "@/config";
import { setClickHouseReadinessForTest } from "@/lib/platform/clickhouse/readiness-state";
import { experimentalFeatureEnabled } from "@/lib/platform/experimental-features";

// These tests read a migrated ClickHouse: the migration check is `readiness.integration.test.ts`.
setClickHouseReadinessForTest(true);

const OSS = "Ratel OSS";
const CLOUD = "Ratel";

/** The flag settings, as `config.ts` resolves them from these values. */
const settings = (override: ConfigOverride = {}) => resolveConfig({ override });

test("an experimental feature is off with nothing set", () => {
  assert.equal(experimentalFeatureEnabled("evalGate", settings(), OSS), false);
  assert.equal(experimentalFeatureEnabled("evalGate", settings(), CLOUD), false);
});

test("its own flag turns it on in either edition, and only it", () => {
  const config = settings({ flags: { evalGate: true } });
  for (const edition of [OSS, CLOUD]) {
    assert.equal(experimentalFeatureEnabled("evalGate", config, edition), true);
    assert.equal(experimentalFeatureEnabled("mcpApps", config, edition), false);
  }
});

test("experimentalFeatures turns every feature on in the open-source edition", () => {
  const config = settings({ experimentalFeatures: true });
  for (const flag of ["evalGate", "mcpApps"] as const) {
    assert.equal(experimentalFeatureEnabled(flag, config, OSS), true);
  }
  assert.equal(
    experimentalFeatureEnabled("evalGate", settings({ experimentalFeatures: false }), OSS),
    false,
  );
});

test("Cloud ignores experimentalFeatures", () => {
  assert.equal(
    experimentalFeatureEnabled("evalGate", settings({ experimentalFeatures: true }), CLOUD),
    false,
  );
  assert.equal(
    experimentalFeatureEnabled(
      "evalGate",
      settings({ experimentalFeatures: true, flags: { evalGate: true } }),
      CLOUD,
    ),
    true,
  );
});

// RP-13: an edition may supply the switches through the optional `featureFlags` port.
test("without a port, featureEnabled reads the configuration as experimentalFeatureEnabled does", async () => {
  const { featureEnabled } = await import("@/lib/platform/experimental-features");
  const subject = { projectId: "p-1" };
  for (const config of [
    settings(),
    settings({ flags: { evalGate: true } }),
    settings({ flags: { evalGate: false }, experimentalFeatures: true }),
    settings({ experimentalFeatures: true }),
  ]) {
    for (const edition of [OSS, CLOUD]) {
      assert.equal(
        await featureEnabled("evalGate", subject, { config, edition, port: undefined }),
        experimentalFeatureEnabled("evalGate", config, edition),
      );
    }
  }
});

test("with a port, the edition decides each switch for whoever asks", async () => {
  const { featureEnabled } = await import("@/lib/platform/experimental-features");
  const asked: unknown[] = [];
  const port = {
    async enabled(flag: string, subject: unknown) {
      asked.push([flag, subject]);
      return flag === "mcpApps";
    },
  };
  const subject = { organizationId: "org-1", projectId: "p-1", actor: "user_1" };
  const deps = { config: settings(), edition: CLOUD, port };
  assert.equal(await featureEnabled("mcpApps", subject, deps), true);
  assert.equal(await featureEnabled("evalGate", subject, deps), false);
  assert.deepEqual(asked, [
    ["mcpApps", subject],
    ["evalGate", subject],
  ]);
});

test("with a port, a value the configuration forces comes first, either way", async () => {
  const { featureEnabled } = await import("@/lib/platform/experimental-features");
  const on = { enabled: async () => true };
  const off = { enabled: async () => false };
  const subject = {};
  assert.equal(
    await featureEnabled("evalGate", subject, {
      config: settings({ flags: { evalGate: true } }),
      edition: CLOUD,
      port: off,
    }),
    true,
  );
  assert.equal(
    await featureEnabled("evalGate", subject, {
      config: settings({ flags: { evalGate: false } }),
      edition: CLOUD,
      port: on,
    }),
    false,
  );
});

test("with a port, a failed read is off", async () => {
  const { featureEnabled } = await import("@/lib/platform/experimental-features");
  const broken = {
    enabled: async () => {
      throw new Error("flag service down");
    },
  };
  assert.equal(
    await featureEnabled("evalGate", {}, { config: settings(), edition: CLOUD, port: broken }),
    false,
  );
});

// RTL-862: the shell and the page that check the same flag for the same subject share one answer.
test("two decisions of the same flag and subject in one request ask the port once", async () => {
  const { featureEnabled } = await import("@/lib/platform/experimental-features");
  const asked: unknown[] = [];
  const port = {
    async enabled(flag: string, subject: unknown) {
      asked.push([flag, subject]);
      return true;
    },
  };
  const decisions = new Map<string, Promise<boolean>>();
  const deps = { config: settings(), edition: CLOUD, port, decisions };
  const [first, second] = await Promise.all([
    featureEnabled("mcpApps", { organizationId: "org-1" }, deps),
    featureEnabled("mcpApps", { organizationId: "org-1" }, deps),
  ]);
  assert.equal(first, true);
  assert.equal(second, true);
  assert.equal(await featureEnabled("mcpApps", { organizationId: "org-1" }, deps), true);
  assert.deepEqual(asked, [["mcpApps", { organizationId: "org-1" }]]);

  // Another flag, or another subject, is its own decision.
  await featureEnabled("evalGate", { organizationId: "org-1" }, deps);
  await featureEnabled("mcpApps", { organizationId: "org-2" }, deps);
  await featureEnabled("mcpApps", { organizationId: "org-1", actor: "user_1" }, deps);
  assert.equal(asked.length, 4);
});

test("another request, or a caller with its own port and no decisions, asks again", async () => {
  const { featureEnabled } = await import("@/lib/platform/experimental-features");
  let asked = 0;
  const port = {
    async enabled() {
      asked += 1;
      return false;
    },
  };
  const subject = { projectId: "p-1" };
  const base = { config: settings(), edition: CLOUD, port };
  await featureEnabled("evalGate", subject, { ...base, decisions: new Map() });
  await featureEnabled("evalGate", subject, { ...base, decisions: new Map() });
  await featureEnabled("evalGate", subject, base);
  await featureEnabled("evalGate", subject, base);
  assert.equal(asked, 4);
});

test("organizationIdsWithFeature shares the request's decisions", async () => {
  const { featureEnabled, organizationIdsWithFeature } = await import(
    "@/lib/platform/experimental-features"
  );
  let asked = 0;
  const port = {
    async enabled(_flag: string, subject: { organizationId?: string }) {
      asked += 1;
      return subject.organizationId === "org-1";
    },
  };
  const deps = { config: settings(), edition: CLOUD, port, decisions: new Map() };
  const organizations = [{ id: "org-1" }, { id: "org-2" }];
  assert.deepEqual(await organizationIdsWithFeature("mcpApps", organizations, deps), ["org-1"]);
  assert.equal(await featureEnabled("mcpApps", { organizationId: "org-1" }, deps), true);
  assert.equal(asked, 2);
});

// RTL-1770: a helper that passes the request's own getConfig() still shares the request's decisions.
test("the rail's check and the page's projectEntitiesEnabled ask the port once in one request", async (t) => {
  const { setRequestFlagDecisionsForTests } = await import("@/lib/platform/experimental-features");
  const { composition } = await import("@/lib/composition/ports");
  const { getConfig } = await import("@/config");
  const { projectEntitiesEnabled } = await import("@/lib/views/project-entities/flag");
  const { entityPagesOrganizationIds } = await import("@/lib/views/project-entities/nav");
  const asked: unknown[] = [];
  const ports = composition as { featureFlags?: unknown };
  const previous = ports.featureFlags;
  ports.featureFlags = {
    async enabled(flag: string, subject: unknown) {
      asked.push([flag, subject]);
      return true;
    },
  };
  const restore = setRequestFlagDecisionsForTests(new Map());
  t.after(() => {
    ports.featureFlags = previous;
    restore();
  });
  if (getConfig().flags.agentsPages !== undefined) return t.skip("agentsPages is forced here");

  const organization = { id: "org-1" };
  assert.deepEqual(await entityPagesOrganizationIds([organization]), ["org-1"]);
  assert.equal(await projectEntitiesEnabled(organization), true);
  assert.equal(await projectEntitiesEnabled(organization, getConfig()), true);
  assert.deepEqual(asked, [["agentsPages", { organizationId: "org-1" }]]);

  // Another config is not the request's: it asks for itself.
  await projectEntitiesEnabled(organization, settings());
  assert.equal(asked.length, 2);
});

test("each decision's span names its flag and its subject", async () => {
  const { featureEnabled, flagSubjectAttribute } = await import(
    "@/lib/platform/experimental-features"
  );
  const { setPerfPrinter } = await import("@/lib/contracts/timing-spans");
  assert.equal(flagSubjectAttribute({ organizationId: "org-1" }), "organization:org-1");
  assert.equal(flagSubjectAttribute({ organizationId: "org-1", projectId: "p-1" }), "project:p-1");
  assert.equal(
    flagSubjectAttribute({ projectId: "p-1", actor: "project:p-1" }),
    "actor:project:p-1",
  );
  assert.equal(flagSubjectAttribute({}), "none");

  const lines: string[] = [];
  const restore = setPerfPrinter((line) => lines.push(line), true);
  try {
    await featureEnabled(
      "evalGate",
      { organizationId: "org-1" },
      {
        config: settings(),
        edition: CLOUD,
        port: { enabled: async () => true },
      },
    );
  } finally {
    restore();
  }
  assert.equal(lines.length, 1);
  assert.match(
    lines[0] ?? "",
    /^\[perf\] flag\.enabled [0-9.]+ ms flag\.key=evalGate flag\.subject=organization:org-1$/,
  );
});

// RTL-2188: a switch that needs a part of the deployment is off without it, whatever forces it.
test("the RQL switches are off without a ClickHouse URL and the RQL password", async () => {
  const { deploymentCanRun, featureEnabled, featureOffForAll } = await import(
    "@/lib/platform/experimental-features"
  );
  const subject = { projectId: "p-1" };
  const forced = { flags: { rqlClickhouse: true, rqlClickhouseShadow: true } } as const;
  const ready = { telemetry: { clickhouse: { url: "http://localhost:8123", rqlPassword: "x" } } };
  for (const flag of ["rqlClickhouse", "rqlClickhouseShadow"] as const) {
    for (const config of [
      settings({ experimentalFeatures: true }),
      settings({ ...forced }),
      settings({ experimentalFeatures: true, telemetry: { clickhouse: { url: "http://x:8123" } } }),
    ]) {
      assert.equal(deploymentCanRun(flag, config), false);
      assert.equal(experimentalFeatureEnabled(flag, config, OSS), false);
      assert.equal(
        await featureEnabled(flag, subject, { config, edition: OSS, port: undefined }),
        false,
      );
      const port = { enabled: async () => true };
      assert.equal(await featureEnabled(flag, subject, { config, edition: CLOUD, port }), false);
      assert.equal(featureOffForAll(flag, { config, port }), true);
    }
    const on = settings({ ...forced, ...ready });
    assert.equal(deploymentCanRun(flag, on), true);
    assert.equal(
      await featureEnabled(flag, subject, { config: on, edition: CLOUD, port: undefined }),
      true,
    );
    assert.equal(
      experimentalFeatureEnabled(flag, settings({ experimentalFeatures: true, ...ready }), OSS),
      true,
    );
  }
  assert.equal(deploymentCanRun("evalGate", settings()), true);
});
