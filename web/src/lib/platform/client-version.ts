import { annotateActiveSpan, type SpanEnrichmentContext } from "@/lib/platform/otel/enrich";

/**
 * The Ratel client that sent a request to a Ratel API, from its
 * `User-Agent: ratel-<client>/<version>` header (ADR 0014). The server only
 * reads it: it tags the request span and the request log, and never refuses
 * or changes a response on it.
 */
export type ClientName = "cli" | "sdk-ts" | "sdk-python" | "console";
export type RatelClient = { name: ClientName; version: string };
export type ClientLogFields = { client_name?: ClientName; client_version?: string };

type AnnotateSpan = (context: SpanEnrichmentContext) => void;

const MAX_VERSION_LENGTH = 32;
// The product token must open the header. The version is a semver or a PEP 440
// release (`0.4.0rc1`): three numbers, then only `[0-9A-Za-z.+-]`, so a hostile
// header cannot carry other content into a log line. A space or the end follows it.
const CLIENT_PATTERN =
  /^ratel-(cli|sdk-ts|sdk-python|console)\/(\d+\.\d+\.\d+[0-9A-Za-z.+-]*)(?: |$)/;

export function parseClient(userAgent: string | null | undefined): RatelClient | null {
  if (!userAgent || /[\r\n]/.test(userAgent)) return null;
  const match = CLIENT_PATTERN.exec(userAgent);
  if (!match) return null;
  const version = match[2];
  if (version.length > MAX_VERSION_LENGTH) return null;
  return { name: match[1] as ClientName, version };
}

/** Tags the request span with the client and returns its request log fields. */
export function recordClient(
  request: Request,
  annotateSpan: AnnotateSpan = annotateActiveSpan,
): ClientLogFields {
  const client = parseClient(request.headers.get("user-agent"));
  if (!client) return {};
  const fields = { client_name: client.name, client_version: client.version };
  annotateSpan(fields);
  return fields;
}
