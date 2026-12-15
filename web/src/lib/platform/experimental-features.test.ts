import assert from "node:assert/strict";
import { test } from "node:test";
import { type ConfigOverride, resolveConfig } from "@/config";
import { CORE_FLAGS } from "@/lib/contracts/feature-flags";
import { setClickHouseReadinessForTest } from "@/lib/platform/clickhouse/readiness-state";
import { experimentalFeatureEnabled, featureEnabled } from "@/lib/platform/experimental-features";

// These tests read a migrated ClickHouse: the migration check is `readiness.integration.test.ts`.
setClickHouseReadinessForTest(true);

const OSS = "Ratel OSS";
const CLOUD = "Ratel";

/** The flag settings, as `config.ts` resolves them from these values. */
const settings = (override: ConfigOverride = {}) => resolveConfig({ override });

/** The settings the RQL switches need: a ClickHouse URL and the RQL password. */
const CLICKHOUSE_READY = {
  telemetry: { clickhouse: { url: "http://localhost:8123", rqlPassword: "x" } },
} as const;

/**
 * A plain switch for the examples: `rqlClickhouseShadow` on a deployment that can run it, so only
 * its flag settings decide it.
 */
const FLAG = "rqlClickhouseShadow";
const ready = (override: ConfigOverride = {}) => settings({ ...CLICKHOUSE_READY, ...override });

test("an experimental feature is off with nothing set", () => {
  assert.equal(experimentalFeatureEnabled(FLAG, ready(), OSS), false);
  assert.equal(experimentalFeatureEnabled(FLAG, ready(), CLOUD), false);
});

test("its own flag turns it on in either edition, and only it", () => {
  const config = ready({ flags: { [FLAG]: true } });
  for (const edition of [OSS, CLOUD]) {
    assert.equal(experimentalFeatureEnabled(FLAG, config, edition), true);
    assert.equal(experimentalFeatureEnabled("rqlClickhouse", config, edition), false);
  }
});

test("a fresh open-source install has every switch off", () => {
  assert.deepEqual(
    CORE_FLAGS.filter((flag) => experimentalFeatureEnabled(flag, ready(), OSS)),
    [],
  );
});

test("Cloud without a port keeps every switch off unless forced", () => {
  for (const flag of CORE_FLAGS) {
    assert.equal(experimentalFeatureEnabled(flag, ready(), CLOUD), false, flag);
    assert.equal(
      experimentalFeatureEnabled(flag, ready({ experimentalFeatures: true }), CLOUD),
      false,
      flag,
    );
  }
});

test("experimentalFeatures turns every feature on in the open-source edition", () => {
  const config = ready({ experimentalFeatures: true });
  for (const flag of ["rqlClickhouse", "rqlClickhouseShadow"] as const) {
    assert.equal(experimentalFeatureEnabled(flag, config, OSS), true);
  }
  assert.equal(
    experimentalFeatureEnabled(
      FLAG,
      ready({ experimentalFeatures: true, flags: { [FLAG]: false } }),
      OSS,
    ),
    false,
    "a flag forced off stays off",
  );
  assert.equal(
    experimentalFeatureEnabled(FLAG, ready({ experimentalFeatures: false }), OSS),
    false,
  );
});

test("Cloud ignores experimentalFeatures", () => {
  assert.equal(
    experimentalFeatureEnabled(FLAG, ready({ experimentalFeatures: true }), CLOUD),
    false,
  );
  assert.equal(
    experimentalFeatureEnabled(
      FLAG,
      ready({ experimentalFeatures: true, flags: { [FLAG]: true } }),
      CLOUD,
    ),
    true,
  );
});

// RP-13: an edition may supply the switches through the optional `featureFlags` port.
test("without a port, featureEnabled reads the configuration as experimentalFeatureEnabled does", async () => {
  const subject = { projectId: "p-1" };
  for (const config of [
    ready(),
    ready({ flags: { [FLAG]: true } }),
    ready({ flags: { [FLAG]: false }, experimentalFeatures: true }),
    ready({ experimentalFeatures: true }),
  ]) {
    for (const edition of [OSS, CLOUD]) {
      assert.equal(
        await featureEnabled(FLAG, subject, { config, edition, port: undefined }),
        experimentalFeatureEnabled(FLAG, config, edition),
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
      return flag === "rqlClickhouse";
    },
  };
  const subject = { organizationId: "org-1", projectId: "p-1", actor: "user_1" };
  const deps = { config: ready(), edition: CLOUD, port };
  assert.equal(await featureEnabled("rqlClickhouse", subject, deps), true);
  assert.equal(await featureEnabled(FLAG, subject, deps), false);
  assert.deepEqual(asked, [
    ["rqlClickhouse", subject],
    [FLAG, subject],
  ]);
});

test("with a port, a value the configuration forces comes first, either way", async () => {
  const { featureEnabled } = await import("@/lib/platform/experimental-features");
  const on = { enabled: async () => true };
  const off = { enabled: async () => false };
  const subject = {};
  assert.equal(
    await featureEnabled(FLAG, subject, {
      config: ready({ flags: { [FLAG]: true } }),
      edition: CLOUD,
      port: off,
    }),
    true,
  );
  assert.equal(
    await featureEnabled(FLAG, subject, {
      config: ready({ flags: { [FLAG]: false } }),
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
    await featureEnabled(FLAG, {}, { config: ready(), edition: CLOUD, port: broken }),
    false,
  );
});

test("with a featureFlags port, the port decides in either edition", async () => {
  const on = { enabled: async () => true };
  const off = { enabled: async () => false };
  for (const edition of [OSS, CLOUD])
    for (const flag of CORE_FLAGS) {
      const deps = { config: ready({ experimentalFeatures: true }), edition };
      assert.equal(
        await featureEnabled(flag, {}, { ...deps, port: off }),
        false,
        `${edition} ${flag}`,
      );
      assert.equal(
        await featureEnabled(flag, {}, { ...deps, port: on }),
        true,
        `${edition} ${flag}`,
      );
    }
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
  const deps = { config: ready(), edition: CLOUD, port, decisions };
  const [first, second] = await Promise.all([
    featureEnabled(FLAG, { organizationId: "org-1" }, deps),
    featureEnabled(FLAG, { organizationId: "org-1" }, deps),
  ]);
  assert.equal(first, true);
  assert.equal(second, true);
  assert.equal(await featureEnabled(FLAG, { organizationId: "org-1" }, deps), true);
  assert.deepEqual(asked, [[FLAG, { organizationId: "org-1" }]]);

  // Another flag, or another subject, is its own decision.
  await featureEnabled("rqlClickhouse", { organizationId: "org-1" }, deps);
  await featureEnabled(FLAG, { organizationId: "org-2" }, deps);
  await featureEnabled(FLAG, { organizationId: "org-1", actor: "user_1" }, deps);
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
  const base = { config: ready(), edition: CLOUD, port };
  await featureEnabled(FLAG, subject, { ...base, decisions: new Map() });
  await featureEnabled(FLAG, subject, { ...base, decisions: new Map() });
  await featureEnabled(FLAG, subject, base);
  await featureEnabled(FLAG, subject, base);
  assert.equal(asked, 4);
});

// RTL-1770: a helper that passes the request's own getConfig() still shares the request's decisions.
test("the rail's check and a page's check with getConfig() ask the port once in one request", async (t) => {
  const { featureEnabled, setRequestFlagDecisionsForTests } = await import(
    "@/lib/platform/experimental-features"
  );
  const { composition } = await import("@/lib/composition/ports");
  const { getConfig, resetConfigForTests } = await import("@/config");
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
  // The switch needs ClickHouse: this process's config gets the settings it reads.
  const env = { CLICKHOUSE_URL: "http://localhost:8123", CLICKHOUSE_RQL_PASSWORD: "x" };
  const saved = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  resetConfigForTests();
  t.after(() => {
    ports.featureFlags = previous;
    restore();
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    resetConfigForTests();
  });
  if (getConfig().flags[FLAG] !== undefined) {
    return t.skip(`${FLAG} is forced here`);
  }

  const subject = { organizationId: "org-1" };
  assert.equal(await featureEnabled(FLAG, subject), true);
  assert.equal(await featureEnabled(FLAG, subject), true);
  assert.equal(await featureEnabled(FLAG, subject, { config: getConfig() }), true);
  assert.deepEqual(asked, [[FLAG, subject]]);

  // Another config is not the request's: it asks for itself.
  await featureEnabled(FLAG, subject, { config: ready() });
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
      FLAG,
      { organizationId: "org-1" },
      {
        config: ready(),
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
    /^\[perf\] flag\.enabled [0-9.]+ ms flag\.key=rqlClickhouseShadow flag\.subject=organization:org-1$/,
  );
});

// RTL-2188: a switch that needs a part of the deployment is off without it, whatever forces it.
test("the RQL switches are off without a ClickHouse URL and the RQL password", async () => {
  const { deploymentCanRun, featureEnabled } = await import("@/lib/platform/experimental-features");
  const subject = { projectId: "p-1" };
  const forced = { flags: { rqlClickhouse: true, rqlClickhouseShadow: true } } as const;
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
    }
    const on = settings({ ...forced, ...CLICKHOUSE_READY });
    assert.equal(deploymentCanRun(flag, on), true);
    assert.equal(
      await featureEnabled(flag, subject, { config: on, edition: CLOUD, port: undefined }),
      true,
    );
    assert.equal(
      experimentalFeatureEnabled(flag, ready({ experimentalFeatures: true }), OSS),
      true,
    );
  }
});
