import assert from "node:assert/strict";
import { test } from "node:test";
import { type Config, resolveConfig } from "@/config";
import { CORE_FLAGS, type CoreFlag, type FlagSubject } from "@/lib/contracts/feature-flags";
import {
  PII_REDACTION_FLAG,
  piiRedactionDecided,
  piiRedactionOffForAll,
  piiRedactionOn,
} from "@/lib/platform/pii-redaction-flag";

const PROJECT = { projectId: "p1" };
const NOTHING_SET = resolveConfig();
const oss = (config: Config) => ({ config, edition: "Ratel OSS", port: undefined });

test("piiRedaction is a core switch, so an edition's flags port can decide it", () => {
  assert.equal(PII_REDACTION_FLAG, "piiRedaction");
  assert.ok((CORE_FLAGS as readonly string[]).includes(PII_REDACTION_FLAG));
});

test("OSS: off with nothing set, on with the switch, off when the switch says off", async () => {
  assert.equal(await piiRedactionOn(PROJECT, oss(NOTHING_SET)), false);
  const set = (piiRedaction: boolean) =>
    oss(resolveConfig({ override: { flags: { piiRedaction } } }));
  assert.equal(await piiRedactionOn(PROJECT, set(true)), true);
  assert.equal(await piiRedactionOn(PROJECT, set(false)), false);
  assert.equal(
    await piiRedactionOn(PROJECT, oss(resolveConfig({ env: { FF_PII_REDACTION: "1" } }))),
    true,
  );
  assert.equal(
    await piiRedactionOn(PROJECT, oss(resolveConfig({ override: { flags: { mcpApps: true } } }))),
    false,
  );
});

test("Cloud: the flags port decides it for the project; a failed decision is off", async () => {
  const asked: [CoreFlag, FlagSubject][] = [];
  const port = (answer: boolean | Error) => ({
    async enabled(flag: CoreFlag, subject: FlagSubject) {
      asked.push([flag, subject]);
      if (answer instanceof Error) throw answer;
      return answer;
    },
  });
  const cloud = (answer: boolean | Error) => ({
    config: NOTHING_SET,
    edition: "Ratel",
    port: port(answer),
  });
  assert.equal(await piiRedactionOn(PROJECT, cloud(true)), true);
  assert.deepEqual(asked, [["piiRedaction", PROJECT]]);
  assert.equal(await piiRedactionOn(PROJECT, cloud(false)), false);
  assert.equal(await piiRedactionOn(PROJECT, cloud(new Error("flags are down"))), false);
});

test("ingest asks for the decision itself: a failed one is an error, not off", async () => {
  const port = (answer: boolean | Error) => ({
    config: NOTHING_SET,
    edition: "Ratel",
    port: {
      async enabled() {
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
  });
  assert.equal(await piiRedactionDecided(PROJECT, port(true)), true);
  assert.equal(await piiRedactionDecided(PROJECT, port(false)), false);
  await assert.rejects(
    piiRedactionDecided(PROJECT, port(new Error("flags are down"))),
    /flags are down/,
  );
  // A value the operator forced is read without the port, and without the port there is no read to fail.
  const forced = {
    ...port(new Error("flags are down")),
    config: resolveConfig({ override: { flags: { piiRedaction: true } } }),
  };
  assert.equal(await piiRedactionDecided(PROJECT, forced), true);
  assert.equal(await piiRedactionDecided(PROJECT, oss(NOTHING_SET)), false);
});

test("off for all is known with no project: OSS without the switch, or the operator turned it off", () => {
  assert.equal(piiRedactionOffForAll(oss(NOTHING_SET)), true);
  const set = (piiRedaction: boolean) => resolveConfig({ override: { flags: { piiRedaction } } });
  assert.equal(piiRedactionOffForAll(oss(set(true))), false);
  // With the edition's port, each project is decided on its own, unless the operator forced off.
  const port = { enabled: async () => true };
  assert.equal(piiRedactionOffForAll({ config: NOTHING_SET, edition: "Ratel", port }), false);
  assert.equal(piiRedactionOffForAll({ config: set(false), edition: "Ratel", port }), true);
});
