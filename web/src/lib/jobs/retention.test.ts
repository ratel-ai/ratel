import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import {
  DATA_RETENTION_KEY,
  DEFAULT_SPAN_RETENTION_DAYS,
  dataRetention,
  decideRetention,
  spanRetentionDays,
} from "@/lib/jobs/retention";

const OSS = "Ratel OSS";
const CLOUD = "Ratel";
const config = (env: Record<string, string> = {}) => resolveConfig({ env });
const recorded = (value: string | undefined) => {
  const asked: string[] = [];
  return {
    asked,
    readInstallDefault: async (key: string) => {
      asked.push(key);
      return value;
    },
  };
};

test("D11: a new open-source install deletes past 90 days", async () => {
  const install = recorded("on");
  assert.deepEqual(await dataRetention({ config: config(), edition: OSS, ...install }), {
    enabled: true,
    why: "new-install",
  });
  assert.deepEqual(install.asked, [DATA_RETENTION_KEY]);
  assert.equal(spanRetentionDays(config(), OSS), 90);
  assert.equal(DEFAULT_SPAN_RETENTION_DAYS.openSource, 90);
});

test("D11: an install upgraded with data keeps it, and says why", async () => {
  assert.deepEqual(await dataRetention({ config: config(), edition: OSS, ...recorded("off") }), {
    enabled: false,
    why: "upgraded-install",
  });
});

test("an install default that cannot be read, or was never recorded, deletes nothing", async () => {
  const failing = {
    readInstallDefault: async () => {
      throw new Error("no table");
    },
  };
  assert.deepEqual(await dataRetention({ config: config(), edition: OSS, ...failing }), {
    enabled: false,
    why: "unknown",
  });
  assert.equal(decideRetention(undefined, undefined, OSS).enabled, false);
});

test("DATA_RETENTION_ENABLED decides over the install, and the install is then not read", async () => {
  const on = recorded("off");
  assert.deepEqual(
    await dataRetention({ config: config({ DATA_RETENTION_ENABLED: "1" }), edition: OSS, ...on }),
    { enabled: true, why: "setting" },
  );
  const off = recorded("on");
  assert.deepEqual(
    await dataRetention({ config: config({ DATA_RETENTION_ENABLED: "0" }), edition: OSS, ...off }),
    { enabled: false, why: "setting" },
  );
  assert.deepEqual([...on.asked, ...off.asked], []);
});

test("Cloud is unchanged: off unless set, 30 days unless set, whatever the install recorded", async () => {
  const install = recorded("on");
  assert.deepEqual(await dataRetention({ config: config(), edition: CLOUD, ...install }), {
    enabled: false,
    why: "edition",
  });
  assert.deepEqual(install.asked, []);
  assert.equal(spanRetentionDays(config(), CLOUD), 30);
  assert.equal(spanRetentionDays(config({ OTEL_SPAN_RETENTION_DAYS: "14" }), OSS), 14);
  assert.equal(spanRetentionDays(config({ OTEL_SPAN_RETENTION_DAYS: "14" }), CLOUD), 14);
});
