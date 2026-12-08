import assert from "node:assert/strict";
import { test } from "node:test";
import { type ConfigOverride, resolveConfig } from "@/config";
import { CORE_FLAGS, OSS_DEFAULT_ON, OSS_OPT_IN } from "@/lib/contracts/feature-flags";
import {
  experimentalFeatureEnabled,
  featureEnabled,
  featureOffForAll,
  showsTurnOnState,
} from "@/lib/platform/experimental-features";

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
    assert.equal(experimentalFeatureEnabled("rankingCatalogDrift", config, edition), false);
  }
});

test("D4: a fresh open-source install has Sentiment, Hallucinations, tool-run insights and MCP Apps on", () => {
  assert.deepEqual(
    CORE_FLAGS.filter((flag) => experimentalFeatureEnabled(flag, settings(), OSS)),
    ["mcpApps", "toolRunInsights", "sentimentAnalysis", "hallucinationDetection"],
  );
  assert.deepEqual([...OSS_DEFAULT_ON].sort(), [
    "hallucinationDetection",
    "mcpApps",
    "sentimentAnalysis",
    "toolRunInsights",
  ]);
});

test("D4: each default is a forced value away from off", () => {
  for (const flag of OSS_DEFAULT_ON)
    assert.equal(
      experimentalFeatureEnabled(flag, settings({ flags: { [flag]: false } }), OSS),
      false,
    );
});

test("D4: Cloud without a port keeps every switch off unless forced", () => {
  for (const flag of CORE_FLAGS) {
    assert.equal(experimentalFeatureEnabled(flag, settings(), CLOUD), false, flag);
    assert.equal(
      experimentalFeatureEnabled(flag, settings({ experimentalFeatures: true }), CLOUD),
      false,
      flag,
    );
  }
});

test("D4: GitHub repositories, agents and evals are on only by their own flag", () => {
  for (const flag of OSS_OPT_IN) {
    assert.equal(
      experimentalFeatureEnabled(flag, settings({ experimentalFeatures: true }), OSS),
      false,
    );
    assert.equal(
      experimentalFeatureEnabled(flag, settings({ flags: { [flag]: true } }), OSS),
      true,
    );
  }
});

test("experimentalFeatures turns every other feature on in the open-source edition", () => {
  const config = settings({ experimentalFeatures: true });
  for (const flag of ["evalGate", "rankingCatalogDrift", "runSteps", "agentConfig"] as const) {
    assert.equal(experimentalFeatureEnabled(flag, config, OSS), true);
  }
  assert.equal(
    experimentalFeatureEnabled(
      "evalGate",
      settings({ experimentalFeatures: true, flags: { evalGate: false } }),
      OSS,
    ),
    false,
    "a flag forced off stays off",
  );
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

test("a page behind a switch that is off says what to set only on an open-source install that left it unset", () => {
  const port = { enabled: async () => false };
  const config = settings();
  assert.equal(showsTurnOnState("agents", { config, edition: OSS, port: undefined }), true);
  assert.equal(showsTurnOnState("agents", { config, edition: CLOUD, port: undefined }), false);
  assert.equal(showsTurnOnState("agents", { config, edition: OSS, port }), false);
  assert.equal(showsTurnOnState("agents", { config, edition: CLOUD, port }), false);
  const forcedOff = settings({ flags: { agents: false } });
  assert.equal(
    showsTurnOnState("agents", { config: forcedOff, edition: OSS, port: undefined }),
    false,
  );
});

test("featureOffForAll: a default-on switch is not off for all, an opt-in one is", () => {
  const deps = { config: settings(), edition: OSS, port: undefined };
  assert.equal(featureOffForAll("sentimentAnalysis", deps), false);
  assert.equal(featureOffForAll("githubRepositories", deps), true);
});

// RP-13: an edition may supply the switches through the optional `featureFlags` port.
test("without a port, featureEnabled reads the configuration as experimentalFeatureEnabled does", async () => {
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

test("D4 leaves a port in charge: with a featureFlags port, the port decides even the open-source defaults", async () => {
  const on = { enabled: async () => true };
  const off = { enabled: async () => false };
  for (const edition of [OSS, CLOUD])
    for (const flag of [...OSS_DEFAULT_ON, ...OSS_OPT_IN]) {
      const deps = { config: settings({ experimentalFeatures: true }), edition };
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
      assert.equal(
        featureOffForAll(flag, { ...deps, port: off }),
        false,
        "the port may turn it on",
      );
    }
});
