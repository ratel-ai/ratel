import { randomUUID } from "node:crypto";
import type { OtlpTransport } from "@/lib/ingest/otlp/http";
import type { LogError } from "@/lib/platform/logger";
import {
  ENVELOPE_VERSION,
  type Envelope,
  type EnvelopeContentEncoding,
  type EnvelopeSignal,
} from "./envelope";

/**
 * The Kafka writer of this core (ADR-0010, `INGEST_KAFKA_WRITE`): a route that accepted a request
 * publishes it as one envelope and answers as a gateway does. Nothing here loads a Kafka client:
 * `ingest-writer.ts` does, and only with the switch on.
 */
export interface IngestWriterDeps {
  /** `INGEST_KAFKA_WRITE`, read per request. */
  enabled: () => boolean;
  /** Resolves once the message is durable, on the organization's topic; rejects otherwise. */
  publish: (envelope: Envelope) => Promise<void>;
  /**
   * The project's organization (`projects.organization_id`), when the route has no organization
   * row: the organization never refuses a request (ADR-0010).
   */
  organizationIdOf: (projectId: string) => Promise<string>;
  /** A publish that has not confirmed by then is a failure (ADR-0010: 10 s). */
  timeoutMs?: number;
  now?: () => number;
}

/** What accept knows of a request it took. */
export interface AcceptedRequest {
  projectId: string;
  /** The organization row's id; absent, `organizationIdOf` reads it from the project. */
  organizationId: string | undefined;
  keyId: string;
  keyPolicy: Envelope["keyPolicy"];
  signal: EnvelopeSignal;
  contentType: Envelope["contentType"];
  /** The request's `Content-Encoding`, as sent; the route has already refused an unknown one. */
  contentEncoding: string | null;
  /** The body as received, not decoded. */
  body: Uint8Array;
}

export const PUBLISH_TIMEOUT_MS = 10_000;

/** The one new refusal of ADR-0010: the gateway's 503. */
export const UNAVAILABLE_MESSAGE = "Ingestion is not available. Try again.";

/** Publishes the request; `false` when it is not durable (the route answers 503). Never throws. */
export async function publishAccepted(
  request: AcceptedRequest,
  deps: IngestWriterDeps,
  observers: { logError: LogError; captureFailure: (error: unknown) => void },
): Promise<boolean> {
  const receivedAt = deps.now?.() ?? Date.now();
  let timer: NodeJS.Timeout | undefined;
  const timeoutMs = deps.timeoutMs ?? PUBLISH_TIMEOUT_MS;
  try {
    const envelope = await envelopeOf(request, receivedAt, deps);
    await Promise.race([
      deps.publish(envelope),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`ingest publish did not confirm in ${timeoutMs} ms`)),
          timeoutMs,
        );
      }),
    ]);
    return true;
  } catch (error) {
    observers.logError("ingest publish failed", error, {
      project_id: request.projectId,
      signal: request.signal,
      body_bytes: request.body.byteLength,
    });
    observers.captureFailure(error);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function envelopeOf(
  request: AcceptedRequest,
  receivedAt: number,
  deps: IngestWriterDeps,
): Promise<Envelope> {
  return {
    version: ENVELOPE_VERSION,
    id: randomUUID(),
    projectId: request.projectId,
    organizationId: request.organizationId ?? (await deps.organizationIdOf(request.projectId)),
    keyId: request.keyId,
    keyPolicy: {
      appendOnlyIngest: request.keyPolicy.appendOnlyIngest,
      sharedKeyLimits: request.keyPolicy.sharedKeyLimits,
    },
    signal: request.signal,
    contentType: request.contentType,
    contentEncoding: envelopeEncoding(request.contentEncoding),
    receivedAt,
    body: request.body,
  };
}

/** The gateway's 503: retry in 5 s. */
export function unavailableResponse(): Response {
  return Response.json(
    { error: UNAVAILABLE_MESSAGE },
    { status: 503, headers: { "retry-after": "5" } },
  );
}

/** The gateway's 202 for traces and logs: an empty full-success response, no count headers. */
export function publishedOtlpResponse(transport: OtlpTransport): Response {
  if (transport === "protobuf") {
    return new Response(new Uint8Array(0), {
      status: 202,
      headers: { "content-type": "application/x-protobuf" },
    });
  }
  return Response.json({}, { status: 202 });
}

export function envelopeContentType(transport: OtlpTransport): Envelope["contentType"] {
  return transport === "json" ? "application/json" : "application/x-protobuf";
}

function envelopeEncoding(contentEncoding: string | null): EnvelopeContentEncoding {
  const encoding = (contentEncoding ?? "").trim().toLowerCase();
  if (encoding === "gzip" || encoding === "x-gzip") return "gzip";
  if (encoding === "deflate") return "deflate";
  return "identity";
}
