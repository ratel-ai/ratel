#!/usr/bin/env tsx
/**
 * Fill the sender's own span attributes (RTL-1775) of the spans a project stored before ingest kept
 * them, from the raw OTLP exports the raw store still holds (`otlp_raw_exports`, kept
 * `OTLP_RAW_RETENTION_DAYS`). RQL's `attributes['key']` and the attribute key list read these
 * attributes. A span older than the raw store keeps the attributes it has.
 *
 * Run it before `backfill:trace-properties`: that fill reads the stored attributes of the traces
 * the raw store no longer holds.
 *
 * It also records the trace property keys of each export as live ingest does: a key of the user's
 * own appears in Settings › Trace properties as detected, ready to index; a standard property is
 * indexed at first sight and the fill of its values is queued. It records only a key the project
 * does not hold, so a known key keeps its count and state.
 *
 * It is a dry run by default: it counts the spans, attribute keys and property keys it would write
 * and writes nothing. Pass `--apply` to write. It adds only a key a row or the project does not
 * hold, so it is safe to re-run and to interrupt: a second run writes nothing. It logs counts only,
 * never a key or a value.
 *
 * Usage:
 *   DATABASE_URL=… pnpm --filter @ratel/platform backfill:span-attributes --project <id> [--apply] [--since <ISO date>] [--page-size <n>]
 */

import "./load-env";
import { getDb } from "@/lib/platform/db/client";
import {
  backfillSpanAttributes,
  spanAttributeBackfillOptionsFromArgs,
} from "@/lib/synthesis/traces/span-attribute-backfill";

async function main() {
  const options = spanAttributeBackfillOptionsFromArgs(process.argv.slice(2));
  const { apply, projectId } = options;
  console.log(
    `${apply ? "Filling" : "Dry run (pass --apply to write): counting"} span attributes of project ${projectId} from the raw store`,
  );
  const { exports, undecodable, storedSpans, spans, keys, propertyKeys, batches } =
    await backfillSpanAttributes(getDb(), {
      ...options,
      onBatch: (progress) =>
        console.log(
          `… ${progress.spans} spans (${progress.keys} keys), ${progress.propertyKeys} property keys, of ${progress.storedSpans} stored spans from ${progress.exports} exports, ${progress.batches} batches`,
        ),
    });
  const read = `${storedSpans} stored spans from ${exports} exports (${undecodable} undecodable), ${batches} batches`;
  console.log(
    apply
      ? `✓ Span attribute fill complete: ${spans} spans filled with ${keys} keys, ${propertyKeys} trace property keys recorded, of ${read}.`
      : `✓ Span attribute fill dry run: ${spans} spans to fill with ${keys} keys, ${propertyKeys} trace property keys to record, of ${read}. Nothing was written; pass --apply to write.`,
  );
  process.exit(0);
}

main().catch((err) => {
  console.error(`✗ Span attribute fill failed: ${err instanceof Error ? err.message : err}`);
  process.exit(1);
});
