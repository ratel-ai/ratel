import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeEnvelope, type Envelope, encodeEnvelope } from "./envelope";
import {
  type Deployment,
  deploymentOver,
  dumpTables,
  envelopeHandler,
  envelopeOf,
  type IngestBody,
  killableClient,
  setupDeployment,
  usageOf,
} from "./test-support";

/**
 * Delivery is at least once (ADR-0010): a message that is processed again, and a process that is
 * killed at any statement, must leave every table as one clean run does. The exceptions are listed
 * in the ADR.
 *
 * The cases are in two files, so that CI can run them on two shards: logs with their spans in
 * `duplicate-safety-logs.integration.test.ts`, the others in `duplicate-safety.integration.test.ts`.
 */

/** One test: the process is killed at each statement in turn, and the queue delivers again. */
export function killedAtEveryStatement(label: string, load: () => Promise<Envelope[]>): void {
  test(`${label}: killed at every statement, then delivered again, equals a clean run`, async () => {
    const envelopes = await load();
    const clean = await cleanRun(envelopes);
    let killPoints = 0;
    for (let at = 1; ; at++) {
      const healthy = await setupDeployment();
      const connection = killableClient(healthy.client, at);
      const dying = envelopeHandler(deploymentOver(connection.client));
      for (const envelope of envelopes) {
        if (connection.dead()) break;
        await dying(envelope, { attempt: 1 });
      }
      const finished = !connection.dead();
      // The next process reads the queue from the message in hand; here, from the start.
      await processAll(healthy, envelopes);
      assert.deepEqual(await tablesOf(healthy), clean.tables, `killed at statement ${at}`);
      assert.ok((await usageOf(healthy)) <= clean.usage, `usage, killed at statement ${at}`);
      await healthy.client.close();
      if (finished) break;
      killPoints += 1;
    }
    assert.ok(killPoints >= 8, `${killPoints} kill points`);
  });
}

/** Columns that a second run must not change, and that differ between two databases. */
const KEEP = ["otlp_raw_exports.id", "api_keys.last_used_at"];

/** The counter can miss a killed delivery's events; it never counts them twice. Compared apart. */
export async function tablesOf(deployment: Deployment): Promise<Record<string, string[]>> {
  const { test_event_usage: _usage, ...dump } = await dumpTables(deployment, { keep: KEEP });
  return dump;
}

interface Batch {
  traces?: IngestBody[];
  logs?: IngestBody[];
  events?: IngestBody[];
}

/** The envelopes of a batch, as a gateway writes them and a consumer reads them. */
export async function envelopesOf({
  traces = [],
  logs = [],
  events = [],
}: Batch): Promise<Envelope[]> {
  return [
    ...traces.map((body) => envelopeOf("traces", body)),
    ...logs.map((body) => envelopeOf("logs", body)),
    ...events.map((body) => envelopeOf("events", body)),
  ].map((envelope) => decodeEnvelope(encodeEnvelope(envelope)));
}

export async function processAll(
  deployment: Deployment,
  envelopes: readonly Envelope[],
): Promise<void> {
  const handler = envelopeHandler(deployment);
  for (const envelope of envelopes) {
    assert.deepEqual(await handler(envelope, { attempt: 1 }), { outcome: "ack" });
  }
}

export async function cleanRun(envelopes: readonly Envelope[]) {
  const deployment = await setupDeployment();
  await processAll(deployment, envelopes);
  const result = { tables: await tablesOf(deployment), usage: await usageOf(deployment) };
  await deployment.client.close();
  return result;
}
