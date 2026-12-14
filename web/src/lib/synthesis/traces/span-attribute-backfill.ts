import { gunzipSync } from "node:zlib";
import { sql } from "drizzle-orm";
import type { GeoAttributes } from "@/lib/ingest/geo/attributes";
import { loadGeoAttributes } from "@/lib/ingest/geo/store";
import { spansReader } from "@/lib/ingest/otlp/clickhouse-write";
import { decodeOtlp } from "@/lib/ingest/otlp/decode";
import { normalizeAiSdkSpans } from "@/lib/ingest/otlp/normalize-ai-sdk";
import { normalizeSemconvAliases } from "@/lib/ingest/otlp/semconv/aliases";
import { MAX_ATTRIBUTE_BYTES, toOtelSpanRows } from "@/lib/ingest/otlp/span-rows";
import type { AttrMap, DecodedSpan } from "@/lib/ingest/otlp/types";
import { type OtlpRawExportBody, readOtlpRawExportPage } from "@/lib/ingest/otlp-raw/store";
import { enqueuePropertyFill } from "@/lib/ingest/properties/fill";
import { createPropertyIngest } from "@/lib/ingest/properties/ingest";
import { isKeptAttributeKey } from "@/lib/ingest/properties/keys";
import {
  type KeySighting,
  listTraceProperties,
  loadIndexedProperties,
  MAX_DETECTED_KEYS,
  type RecordedKey,
  recordPropertyKeys,
} from "@/lib/ingest/properties/store";
import { executeAndWrite } from "@/lib/platform/clickhouse/write";
import type { getDb } from "@/lib/platform/db/client";
import { onClickHouseStage } from "@/lib/synthesis/traces/clickhouse-stage";

/**
 * The fill of the sender's own span attributes (RTL-1775) for spans stored before ingest kept them:
 * RQL's `attributes['key']` and the attribute key list read `otel_spans.attributes`, and those rows
 * hold no key of the sender's. It reads the project's raw OTLP exports (`otlp_raw_exports`, so only
 * the window the raw store still holds, `OTLP_RAW_RETENTION_DAYS`), builds each span's row as
 * ingest does today, and adds to the stored row each kept key ({@link isKeptAttributeKey}) it does
 * not hold. A span whose export the raw store no longer holds is not filled: nothing else holds
 * its keys.
 *
 * - It walks the project's exports oldest first, `pageSize` at a time.
 * - Dry run by default: it counts the spans it would fill and writes only with `apply`.
 * - Idempotent, so resumable: it adds only a key a row does not hold, so a re-run writes nothing
 *   and a value the row holds is never replaced.
 * - It keeps the 16 KiB bound of a row's attributes: a key that does not fit is dropped and the
 *   row is marked truncated, as ingest does.
 * - The project's address and coordinate keys are never stored, as ingest takes them off.
 * - `received_at` is kept, so the summary sweep does not run again for these traces.
 * - It records the trace property keys of every export it reads, as live ingest does
 *   (`propertyIngest.capture`): a key of the user's own is detected, a standard property is indexed
 *   at first sight and the fill of its values is queued. Only a key the project does not hold is
 *   written, so a known key keeps its count and state, and a re-run writes no key. It reads every
 *   stored export, so it records the keys of spans that hold their attributes already too.
 */

export type SpanAttributeBackfillDb = Pick<
  ReturnType<typeof getDb>,
  "execute" | "select" | "insert" | "transaction"
>;

export interface SpanAttributeBackfillOptions {
  projectId: string;
  /** Write the keys. Absent or false, a dry run: walk and count, write nothing. */
  apply?: boolean;
  /** Stored exports read per batch. */
  pageSize?: number;
  /** Only exports received from then on. Absent, every stored one. */
  since?: Date;
  onBatch?: (progress: SpanAttributeBackfillResult) => void;
}

export interface SpanAttributeBackfillResult {
  /** Trace exports read. */
  exports: number;
  /** Stored exports that no longer decode: skipped. */
  undecodable: number;
  /** Stored spans the exports rebuilt. */
  storedSpans: number;
  /** Spans filled (or, in a dry run, that `apply` would fill). */
  spans: number;
  /** Keys added (or, in a dry run, that `apply` would add). */
  keys: number;
  /** Trace property keys recorded (or, in a dry run, that `apply` would record). */
  propertyKeys: number;
  batches: number;
}

interface StoredSpan {
  id: string;
  attributes: AttrMap | null;
  attrs_truncated: boolean;
}

interface SpanFill {
  id: string;
  added: AttrMap;
  /** A kept key did not fit the bound. */
  truncated: boolean;
}

export const SPAN_ATTRIBUTE_BACKFILL_PAGE_SIZE = 50;

export async function backfillSpanAttributes(
  db: SpanAttributeBackfillDb,
  {
    projectId,
    apply = false,
    pageSize = SPAN_ATTRIBUTE_BACKFILL_PAGE_SIZE,
    since = new Date(0),
    onBatch,
  }: SpanAttributeBackfillOptions,
): Promise<SpanAttributeBackfillResult> {
  const progress: SpanAttributeBackfillResult = {
    exports: 0,
    undecodable: 0,
    storedSpans: 0,
    spans: 0,
    keys: 0,
    propertyKeys: 0,
    batches: 0,
  };
  const geo = await loadGeoAttributes(projectId, db);
  const properties = await propertyKeyCapture(db, projectId, apply, progress);
  let after: OtlpRawExportBody | undefined;
  for (;;) {
    const page = await readOtlpRawExportPage(db, { projectId, since, after, limit: pageSize });
    if (page.length === 0) return progress;
    const rebuilt = new Map<string, AttrMap>();
    const traceOf = new Map<string, string>();
    for (const row of page) {
      if (row.signal !== "traces") continue;
      progress.exports += 1;
      const spans = decodeStoredExport(row);
      if (!spans) {
        progress.undecodable += 1;
        continue;
      }
      // A span resent in two exports: its first row, as ingest keeps the first one.
      for (const [id, attributes] of keptAttributes(projectId, spans, geo, traceOf))
        if (!rebuilt.has(id)) rebuilt.set(id, attributes);
      // The spans as ingest captures them: normalized, without the location keys.
      await properties.capture(projectId, spans);
    }
    if (rebuilt.size > 0) {
      const traces = [...new Set([...rebuilt.keys()].map((id) => traceOf.get(id) ?? ""))].map(
        (traceId) => ({ projectId, traceId }),
      );
      // With ClickHouse as the only store, on a stage of the page's traces (`clickhouse-stage.ts`).
      await onClickHouseStage(db, traces, async (on) => {
        const stored = await readStoredSpans(on, projectId, [...rebuilt.keys()]);
        progress.storedSpans += stored.length;
        const fills = stored.flatMap((span) => fillOf(span, rebuilt.get(span.id) ?? {}));
        progress.spans += fills.length;
        progress.keys += fills.reduce((sum, fill) => sum + Object.keys(fill.added).length, 0);
        if (apply && fills.length > 0) await writeFills(on, projectId, fills);
      });
    }
    progress.batches += 1;
    onBatch?.({ ...progress });
    after = page[page.length - 1];
  }
}

/**
 * The script's arguments as backfill options: `--project <id> [--apply] [--since <ISO date>]
 * [--page-size <n>]`. Without `--apply` it is a dry run. `--dry-run` is accepted and changes
 * nothing; with `--apply` it is an error.
 */
export function spanAttributeBackfillOptionsFromArgs(
  argv: readonly string[],
): SpanAttributeBackfillOptions & { apply: boolean; pageSize: number } {
  const value = (flag: string): string | undefined => {
    const index = argv.indexOf(flag);
    if (index < 0) return undefined;
    const next = argv[index + 1];
    if (!next || next.startsWith("--")) throw new Error(`${flag} needs a value`);
    return next;
  };
  const apply = argv.includes("--apply");
  if (apply && argv.includes("--dry-run"))
    throw new Error("--apply and --dry-run cannot go together");
  const projectId = value("--project");
  if (!projectId) throw new Error("--project <id> is required");
  const pageSize = Number(value("--page-size") ?? SPAN_ATTRIBUTE_BACKFILL_PAGE_SIZE);
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0)
    throw new Error("--page-size needs a positive integer");
  const since = value("--since");
  if (since && Number.isNaN(Date.parse(since))) throw new Error("--since needs an ISO date");
  return { projectId, apply, pageSize, ...(since ? { since: new Date(since) } : {}) };
}

/**
 * Each span's kept keys, by row id, as ingest builds the row today: the AI SDK and semconv passes
 * first (fail open, as ingest), without the project's address and coordinate keys.
 */
function keptAttributes(
  projectId: string,
  spans: DecodedSpan[],
  geo: GeoAttributes,
  /** Filled with the trace of each span row. */
  traceOf: Map<string, string>,
): Map<string, AttrMap> {
  try {
    normalizeAiSdkSpans(spans);
  } catch {}
  try {
    normalizeSemconvAliases(spans);
  } catch {}
  const unstored = [geo.address, geo.latitude, geo.longitude];
  for (const map of new Set(spans.flatMap((span) => [span.attributes, span.resourceAttributes])))
    for (const key of unstored) delete map[key];
  const out = new Map<string, AttrMap>();
  for (const row of toOtelSpanRows(projectId, spans)) {
    traceOf.set(row.id, row.traceId);
    const kept = Object.entries(row.attributes).filter(([key]) => isKeptAttributeKey(key));
    if (kept.length > 0) out.set(row.id, Object.fromEntries(kept) as AttrMap);
  }
  return out;
}

/**
 * The property capture of live ingest, writing only the keys the project does not hold. A dry run
 * writes nothing and counts what `recordPropertyKeys` would add: a standard key indexed, a key of
 * the user's own detected while the project has room for it. Counts in `progress.propertyKeys`.
 */
async function propertyKeyCapture(
  db: SpanAttributeBackfillDb,
  projectId: string,
  apply: boolean,
  progress: SpanAttributeBackfillResult,
) {
  const known = await listTraceProperties(projectId, db);
  const names = new Set(known.map((property) => property.name));
  let room = MAX_DETECTED_KEYS - known.filter((property) => property.source === "user").length;
  const wouldRecord = (sightings: KeySighting[]): RecordedKey[] => {
    const user = sightings
      .filter((sighting) => sighting.source === "user")
      .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1))
      .slice(0, Math.max(0, room));
    room -= user.length;
    return [
      ...sightings
        .filter((sighting) => sighting.source === "standard")
        .map(({ name }) => ({ name, state: "indexed" as const, created: true })),
      ...user.map(({ name }) => ({ name, state: "detected" as const, created: true })),
    ];
  };
  return createPropertyIngest({
    record: async (id, sightings) => {
      const unknown = sightings.filter((sighting) => !names.has(sighting.name));
      if (unknown.length === 0) return [];
      for (const { name } of unknown) names.add(name);
      const recorded = apply ? await recordPropertyKeys(id, unknown, db) : wouldRecord(unknown);
      progress.propertyKeys += recorded.filter((key) => key.created).length;
      return recorded;
    },
    indexed: (id) => loadIndexedProperties(id, db),
    ...(apply ? { fill: (id: string, fill: string[]) => enqueuePropertyFill(id, fill, db) } : {}),
    now: Date.now,
  });
}

/**
 * The keys a stored span does not hold, in the rebuilt order, while the row stays within the bound.
 * None when it holds them all, or when none fits and the row is already marked truncated.
 */
function fillOf(span: StoredSpan, rebuilt: AttrMap): SpanFill[] {
  const stored = span.attributes ?? {};
  const added: AttrMap = {};
  let bytes = Buffer.byteLength(JSON.stringify(stored), "utf8");
  let count = Object.keys(stored).length;
  let truncated = false;
  for (const [key, value] of Object.entries(rebuilt)) {
    if (Object.hasOwn(stored, key)) continue;
    const entry =
      (count > 0 ? 1 : 0) +
      Buffer.byteLength(JSON.stringify(key), "utf8") +
      1 +
      Buffer.byteLength(JSON.stringify(value), "utf8");
    if (bytes + entry > MAX_ATTRIBUTE_BYTES) {
      truncated = true;
      continue;
    }
    added[key] = value;
    bytes += entry;
    count += 1;
  }
  if (Object.keys(added).length === 0 && !(truncated && !span.attrs_truncated)) return [];
  return [{ id: span.id, added, truncated }];
}

async function readStoredSpans(
  db: SpanAttributeBackfillDb,
  projectId: string,
  ids: readonly string[],
): Promise<StoredSpan[]> {
  const result = await db.execute(sql`
    select id::text as id, attributes, attrs_truncated from otel_spans
    where project_id = ${projectId}::uuid
      and id in (${sql.join(
        ids.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`);
  return (result as unknown as { rows: StoredSpan[] }).rows;
}

/** Add the keys; a value the row holds by then wins (`||` keeps the right side's). */
async function writeFills(
  db: SpanAttributeBackfillDb,
  projectId: string,
  fills: readonly SpanFill[],
): Promise<void> {
  const values = sql.join(
    fills.map(
      ({ id, added, truncated }) =>
        sql`(${id}::uuid, ${JSON.stringify(added)}::jsonb, ${truncated}::boolean)`,
    ),
    sql`, `,
  );
  // clickhouse-only: its caller runs it on a stage (onClickHouseStage).
  await executeAndWrite(
    db,
    spansReader,
    sql`update otel_spans as s
        set attributes = v.added || coalesce(s.attributes, '{}'::jsonb),
          attrs_truncated = s.attrs_truncated or v.truncated
        from (values ${values}) as v(id, added, truncated)
        where s.id = v.id and s.project_id = ${projectId}::uuid
        returning s.project_id, s.id::text as row_key`,
  );
}

function decodeStoredExport(row: OtlpRawExportBody): DecodedSpan[] | null {
  try {
    return decodeOtlp(row.contentType, new Uint8Array(gunzipSync(row.body)));
  } catch {
    return null;
  }
}
