/**
 * Drains until each trace has its row in `traces`, or fails the build. The drain leaves the spans of the
 * last minute for a later tick, and the seed ends sooner: without this step, `run_rql` finds no trace
 * and no session.
 */
import { runDrainTick } from "@/lib/jobs/drain";
import { ch, chRows } from "@/lib/platform/clickhouse/read-sql";
import { telemetryReadClient } from "@/lib/platform/clickhouse/read-store";

const TIMEOUT_MS = 180_000;
const POLL_MS = 5_000;

const client = await telemetryReadClient();
const deadline = performance.now() + TIMEOUT_MS;
for (;;) {
  const tick = await runDrainTick();
  if (!tick.ok) throw new Error(`The drain failed: ${tick.error ?? "unknown"}`);
  const [count] = await chRows<{ sent: string; stored: string }>(
    client,
    ch`SELECT (SELECT uniqExact(trace_id) FROM spans) AS sent, (SELECT uniqExact(trace_id) FROM traces) AS stored`,
  );
  const [sent, stored] = [Number(count?.sent), Number(count?.stored)];
  console.log(`[finish-drain] ${stored} of ${sent} traces`);
  if (sent > 0 && stored === sent) process.exit(0);
  if (performance.now() > deadline) throw new Error("The drain did not finish in time.");
  await new Promise((resolve) => setTimeout(resolve, POLL_MS));
}
