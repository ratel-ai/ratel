import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { loadFixture } from "@/lib/ledger/turns/real-fixtures";
import {
  cleanRun,
  envelopesOf,
  killedAtEveryStatement,
  processAll,
  tablesOf,
} from "./duplicate-safety-suite";
import { eventsBody, logsBody, SHARED_KEY, setupDeployment, usageOf } from "./test-support";

/** Traces and events, delivered twice or killed on the way (`duplicate-safety-suite.ts`). */

const REAL = join(import.meta.dirname, "../otlp/__fixtures__/real");
const FIXTURES = readdirSync(REAL, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map(({ name }) => name);
const AT = Date.now() - 60_000;

killedAtEveryStatement("traces", () => envelopesOf({ traces: [loadFixture("vercel-ai")[0]] }));
killedAtEveryStatement("events", () => envelopesOf({ events: [eventsBody(AT)] }));
killedAtEveryStatement("events of an append-only key", () =>
  envelopesOf({ events: [eventsBody(AT, SHARED_KEY)] }),
);

test("the real fixtures, logs and events: processed twice equals processed once", async () => {
  const envelopes = await envelopesOf({
    traces: FIXTURES.flatMap((name) => loadFixture(name)),
    logs: [logsBody(), logsBody(SHARED_KEY)],
    events: [eventsBody(AT), eventsBody(AT, SHARED_KEY)],
  });
  const clean = await cleanRun(envelopes);
  const twice = await setupDeployment();
  await processAll(twice, envelopes);
  await processAll(twice, envelopes);
  assert.deepEqual(await tablesOf(twice), clean.tables);
  assert.equal(await usageOf(twice), clean.usage);
  assert.ok(clean.usage > 50);
  await twice.client.close();
});

test("an event that an earlier crash left without metrics gets them on a replay", async () => {
  const envelopes = await envelopesOf({ traces: [loadFixture("vercel-ai")[0]] });
  const clean = await cleanRun(envelopes);
  const deployment = await setupDeployment();
  await processAll(deployment, envelopes);
  await deployment.client.exec("delete from event_metrics");
  await processAll(deployment, envelopes);
  assert.deepEqual(await tablesOf(deployment), clean.tables);
  await deployment.client.close();
});
