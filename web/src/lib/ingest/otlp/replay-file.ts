/**
 * Reads an OTLP/JSON file and cuts it into export requests that ingest accepts, for
 * `scripts/otlp-replay.mts` (`pnpm otlp:replay`). Pure: no network, no database.
 *
 * A file holds one export request (`{ resourceSpans }` or `{ resourceLogs }`), a JSON array of
 * them, or one per line (NDJSON, what the OTel Collector's file exporter writes). Spans and log
 * records are regrouped into batches under a span count and a byte size, each batch repeating
 * the resource and scope its items came with, so nothing is lost and order is kept.
 */

export type ReplaySignal = "traces" | "logs";

export interface ReplayBatch {
  signal: ReplaySignal;
  /** An OTLP/JSON Export{Trace,Logs}ServiceRequest. */
  body: Record<string, unknown>;
  /** Spans or log records in the batch. */
  items: number;
}

export interface ReplayLimits {
  /** Most spans (or log records) per request. Ingest refuses more than 5,000. */
  maxItems: number;
  /** Most bytes of JSON per request. Ingest refuses a body over 4,000,000 bytes. */
  maxBytes: number;
}

/**
 * Ingest's own limits (`MAX_SPANS` and `MAX_BODY_BYTES` in route-handler.ts), repeated here so
 * the replay script does not load the ingest stack; replay-file.test.ts keeps them equal.
 */
export const INGEST_MAX_ITEMS = 5_000;
export const INGEST_MAX_BODY_BYTES = 4_000_000;

/** Under ingest's limits, with room to spare. */
export const DEFAULT_REPLAY_LIMITS: ReplayLimits = { maxItems: 1_000, maxBytes: 3_500_000 };

type Json = Record<string, unknown>;

/** Where each signal keeps its items: `resourceSpans[].scopeSpans[].spans[]`. */
const SHAPE: Record<ReplaySignal, { resources: string; scopes: string; items: string }> = {
  traces: { resources: "resourceSpans", scopes: "scopeSpans", items: "spans" },
  logs: { resources: "resourceLogs", scopes: "scopeLogs", items: "logRecords" },
};

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isExportRequest(value: unknown): value is Json {
  return (
    isObject(value) && (Array.isArray(value.resourceSpans) || Array.isArray(value.resourceLogs))
  );
}

function arrayAt(value: Json, key: string): unknown[] {
  const found = value[key];
  return Array.isArray(found) ? found : [];
}

/** Parse a whole-file JSON value or NDJSON lines into export requests. */
export function parseOtlpJson(text: string): Json[] {
  const whole = tryParse(text);
  if (whole.ok) {
    const items = Array.isArray(whole.value) ? whole.value : [whole.value];
    if (items.every(isExportRequest)) return items;
  }
  const requests: Json[] = [];
  const lines = text.split("\n");
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (line === "") continue;
    const parsed = tryParse(line);
    if (!parsed.ok) throw new Error(`line ${index + 1}: not JSON (${parsed.error})`);
    if (!isExportRequest(parsed.value)) {
      throw new Error(
        `line ${index + 1}: not an OTLP export request (needs resourceSpans or resourceLogs)`,
      );
    }
    requests.push(parsed.value);
  }
  return requests;
}

function tryParse(text: string): { ok: true; value: unknown } | { ok: false; error: string } {
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function bytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

/** Room for the keys, brackets and commas around a resource or scope entry. */
const ENTRY_OVERHEAD = 32;

/** One signal's batches, filled item by item. */
class Batcher {
  private readonly shape;
  private readonly done: ReplayBatch[] = [];
  private resources: Json[] = [];
  private items = 0;
  private size = 0;
  private lastResource: Json | null = null;
  private lastScope: Json | null = null;
  private currentScopeItems: unknown[] | null = null;
  private currentResourceScopes: Json[] | null = null;

  constructor(
    private readonly signal: ReplaySignal,
    private readonly limits: ReplayLimits,
  ) {
    this.shape = SHAPE[signal];
  }

  add(resource: Json, scope: Json, item: unknown): void {
    const itemSize = bytes(item) + 1;
    const resourceSize = bytes(withoutKey(resource, this.shape.scopes)) + ENTRY_OVERHEAD;
    const scopeSize = bytes(withoutKey(scope, this.shape.items)) + ENTRY_OVERHEAD;
    const base = this.shape.resources.length + ENTRY_OVERHEAD;
    if (base + resourceSize + scopeSize + itemSize > this.limits.maxBytes) {
      throw new Error(
        `a ${this.signal === "traces" ? "span" : "log record"} of ${itemSize} bytes is larger than one request may be (${this.limits.maxBytes} bytes)`,
      );
    }
    const newResource = resource !== this.lastResource;
    const newScope = newResource || scope !== this.lastScope;
    const growth = itemSize + (newScope ? scopeSize : 0) + (newResource ? resourceSize : 0);
    if (
      this.items > 0 &&
      (this.items >= this.limits.maxItems || this.size + growth > this.limits.maxBytes)
    ) {
      this.flush();
    }
    if (this.size === 0) this.size = base;
    if (resource !== this.lastResource || this.currentResourceScopes === null) {
      this.currentResourceScopes = [];
      this.resources.push({
        ...withoutKey(resource, this.shape.scopes),
        [this.shape.scopes]: this.currentResourceScopes,
      });
      this.size += resourceSize;
      this.lastResource = resource;
      this.lastScope = null;
    }
    if (scope !== this.lastScope || this.currentScopeItems === null) {
      this.currentScopeItems = [];
      this.currentResourceScopes.push({
        ...withoutKey(scope, this.shape.items),
        [this.shape.items]: this.currentScopeItems,
      });
      this.size += scopeSize;
      this.lastScope = scope;
    }
    this.currentScopeItems.push(item);
    this.items += 1;
    this.size += itemSize;
  }

  flush(): void {
    if (this.items === 0) return;
    this.done.push({
      signal: this.signal,
      body: { [this.shape.resources]: this.resources },
      items: this.items,
    });
    this.resources = [];
    this.items = 0;
    this.size = 0;
    this.lastResource = null;
    this.lastScope = null;
    this.currentResourceScopes = null;
    this.currentScopeItems = null;
  }

  batches(): ReplayBatch[] {
    this.flush();
    return this.done;
  }
}

function withoutKey(value: Json, key: string): Json {
  const { [key]: _dropped, ...rest } = value;
  return rest;
}

/** Regroup every span and log record of the requests into batches under the limits. */
export function batchReplay(
  requests: readonly Json[],
  limits: ReplayLimits = DEFAULT_REPLAY_LIMITS,
): ReplayBatch[] {
  const batchers = {
    traces: new Batcher("traces", limits),
    logs: new Batcher("logs", limits),
  } satisfies Record<ReplaySignal, Batcher>;
  for (const request of requests) {
    for (const signal of ["traces", "logs"] as const) {
      const shape = SHAPE[signal];
      for (const resource of arrayAt(request, shape.resources).filter(isObject)) {
        for (const scope of arrayAt(resource, shape.scopes).filter(isObject)) {
          for (const item of arrayAt(scope, shape.items)) {
            batchers[signal].add(resource, scope, item);
          }
        }
      }
    }
  }
  return [...batchers.traces.batches(), ...batchers.logs.batches()];
}
