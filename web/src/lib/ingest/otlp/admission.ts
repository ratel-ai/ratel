import {
  ADMIT_ALL,
  type SpanRateBucket,
  type TraceAdmission,
  type TraceMeteringPort,
  type TraceMeteringScope,
} from "@/lib/contracts/trace-metering";
import type { LogWarn } from "@/lib/platform/logger";
import {
  createTokenBucketRateLimiter,
  type LocalTokenBucketRateLimiter,
  type RateLimitDecision,
} from "@/lib/platform/rate-limit";

/**
 * The ingest door of a metered organization (RAT-2276): the edition's `admission` answer, and the
 * span rate it sets. A trace past a Hobby allowance is dropped by the meter anyway; refusing it
 * here keeps it off Kafka and off the workers, which every organization shares.
 */

/** When a refused organization may try again: an allowance comes back with the next period. */
export const TRACE_ALLOWANCE_RETRY_AFTER_SECONDS = 3_600;

/** Spans a minute per organization, process-local like the ingest-only key limits. */
export interface SpanRateLimits {
  charge(organizationId: string, bucket: SpanRateBucket, spans: number): RateLimitDecision;
}

/**
 * One token bucket per organization. The bucket's size comes with each answer, so a plan change
 * starts a new bucket. Each process counts on its own: N tasks admit up to N times the rate.
 */
export function createSpanRateLimits(now: () => number = Date.now): SpanRateLimits {
  const limiters = new Map<string, LocalTokenBucketRateLimiter>();
  const limiterFor = (bucket: SpanRateBucket) => {
    const size = `${bucket.perMinute}/${bucket.burst}`;
    const existing = limiters.get(size);
    if (existing) return existing;
    const created = createTokenBucketRateLimiter({
      limitPerMinute: bucket.perMinute,
      burst: bucket.burst,
      now,
    });
    limiters.set(size, created);
    return created;
  };
  return {
    charge: (organizationId, bucket, spans) =>
      limiterFor(bucket).consume(organizationId, Math.max(1, spans)),
  };
}

/** The process-wide span rate the OTLP route charges. */
export const spanRateLimits: SpanRateLimits = createSpanRateLimits();

/**
 * The edition's answer, or {@link ADMIT_ALL} when it has none or fails: refusing a customer's data
 * because a billing read failed is worse than one export past a limit.
 */
export async function readAdmission(
  port: TraceMeteringPort | undefined,
  scope: TraceMeteringScope,
  logWarn: LogWarn,
): Promise<TraceAdmission> {
  if (!port?.admission) return ADMIT_ALL;
  try {
    return await port.admission(scope);
  } catch (err) {
    logWarn("trace admission failed; admitting the export", {
      project_id: scope.projectId,
      org_id: scope.organization.id,
      err: err instanceof Error ? err.message : String(err),
    });
    return ADMIT_ALL;
  }
}

/** 429 for an organization whose new traces would all be dropped. */
export function traceAllowanceResponse(): Response {
  return Response.json(
    {
      error: "Trace allowance reached.",
      reason: "trace_allowance",
      message:
        "This organization's monthly trace allowance is used up. Upgrade in Billing to ingest more.",
    },
    {
      status: 429,
      headers: { "Retry-After": String(TRACE_ALLOWANCE_RETRY_AFTER_SECONDS) },
    },
  );
}

/** 429 for an organization over its span rate. */
export function spanRateLimitedResponse(retryAfterSeconds: number): Response {
  return Response.json(
    {
      error: "Rate limit exceeded.",
      reason: "span_rate",
      message: "Too many spans a minute for this organization's plan. Slow down and retry.",
    },
    { status: 429, headers: { "Retry-After": String(retryAfterSeconds) } },
  );
}
