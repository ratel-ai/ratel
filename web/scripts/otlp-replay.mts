#!/usr/bin/env tsx
/**
 * Loads OTLP files into a project through the ingest API, as an app's exporter would: the
 * open-source way to bring past traces in. It talks HTTP only, so it works against any install.
 *
 *   pnpm --filter @ratel/platform otlp:replay <file or folder>... --key rtl_... [--url http://localhost:3000]
 *
 * Reads OTLP/JSON (`.json`, `.ndjson`, `.jsonl`: one export request, an array of them, or one per
 * line) and OTLP/protobuf trace bodies (`.pb`), each optionally gzipped (`.gz`). A folder is read
 * in file-name order. JSON is re-cut into requests under ingest's limits (1,000 spans, 3.5 MB by
 * default); a protobuf body is sent as it is. Spans go to /v1/traces, log records to /v1/logs.
 *
 * The key may come from RATEL_API_KEY instead of --key. The project is the key's project.
 * Prints counts only. Exits 1 when a request is refused.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { gunzipSync } from "node:zlib";
import {
  batchReplay,
  DEFAULT_REPLAY_LIMITS,
  INGEST_MAX_BODY_BYTES,
  INGEST_MAX_ITEMS,
  parseOtlpJson,
  type ReplaySignal,
} from "@/lib/ingest/otlp/replay-file";

const JSON_FILE = /\.(json|ndjson|jsonl)(\.gz)?$/;
const PROTOBUF_FILE = /\.pb(\.gz)?$/;
const RETRIES = 3;

const USAGE =
  "usage: otlp:replay <file or folder>... --key <project key> [--url http://localhost:3000] [--max-spans 1000]";

interface Request {
  signal: ReplaySignal;
  body: Uint8Array;
  contentType: string;
  items: number | null;
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      key: { type: "string" },
      url: { type: "string", default: "http://localhost:3000" },
      "max-spans": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const key = values.key ?? process.env.RATEL_API_KEY;
  if (!key) throw new Error(`no key: pass --key or set RATEL_API_KEY\n${USAGE}`);
  if (positionals.length === 0) throw new Error(`no file given\n${USAGE}`);
  const base = values.url.replace(/\/+$/, "");
  const maxItems = values["max-spans"] ? Number(values["max-spans"]) : DEFAULT_REPLAY_LIMITS.maxItems;
  if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > INGEST_MAX_ITEMS) {
    throw new Error(`--max-spans must be a whole number from 1 to ${INGEST_MAX_ITEMS}`);
  }

  const files = (await Promise.all(positionals.map(expand))).flat();
  if (files.length === 0) throw new Error("no .json, .ndjson, .jsonl or .pb file found");
  const totals: Record<ReplaySignal, number> = { traces: 0, logs: 0 };
  let sent = 0;
  for (const file of files) {
    for (const request of await requestsFor(file, maxItems)) {
      await post(`${base}/v1/${request.signal}`, key, request);
      sent += 1;
      if (request.items !== null) totals[request.signal] += request.items;
    }
    console.log(`sent ${file}`);
  }
  console.log(
    `done: ${sent} request(s) from ${files.length} file(s), ${totals.traces} span(s) and ${totals.logs} log record(s) from JSON`,
  );
}

/** A file stays as it is; a folder gives its OTLP files in name order. */
async function expand(target: string): Promise<string[]> {
  if (!(await stat(target)).isDirectory()) return [target];
  const names = (await readdir(target)).filter((name) => JSON_FILE.test(name) || PROTOBUF_FILE.test(name));
  return names.sort().map((name) => join(target, name));
}

async function requestsFor(file: string, maxItems: number): Promise<Request[]> {
  const raw = await readFile(file);
  const bytes = file.endsWith(".gz") ? gunzipSync(raw) : raw;
  if (PROTOBUF_FILE.test(file)) {
    if (bytes.byteLength > INGEST_MAX_BODY_BYTES) {
      throw new Error(`${file}: a protobuf body over ${INGEST_MAX_BODY_BYTES} bytes cannot be split; export it as JSON`);
    }
    return [{ signal: "traces", body: bytes, contentType: "application/x-protobuf", items: null }];
  }
  const batches = batchReplay(parseOtlpJson(bytes.toString("utf8")), { ...DEFAULT_REPLAY_LIMITS, maxItems });
  return batches.map((batch) => ({
    signal: batch.signal,
    body: Buffer.from(JSON.stringify(batch.body)),
    contentType: "application/json",
    items: batch.items,
  }));
}

/** POST once, again on 429 or 5xx with a growing wait; any other refusal stops the run. */
async function post(url: string, key: string, request: Request): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    const res = await fetch(url, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": request.contentType },
      body: request.body,
    });
    if (res.ok) return;
    const retryable = res.status === 429 || res.status >= 500;
    if (!retryable || attempt >= RETRIES) {
      const detail = (await res.text()).slice(0, 300);
      throw new Error(`${url} answered ${res.status}: ${detail}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000 * 2 ** (attempt - 1)));
  }
}

main().catch((err: unknown) => {
  console.error(`[otlp:replay] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
