import { z } from "zod";

/**
 * The rules that every endpoint of the Ratel Cloud remote service shares (ADR-0015): the version,
 * the headers, the opaque ids, the closed list of error codes, the upload and download targets,
 * and the size limits.
 */

/** The path prefix of the contract. A breaking change is `v2`; `v1` stays 6 months after it. */
export const CLOUD_REMOTE_BASE_PATH = "/api/cloud/v1";

/** The scope that a Ratel Cloud API key must have to call the VM endpoints. */
export const CLOUD_VMS_SCOPE = "cloud:vms";

const MIB = 1024 * 1024;

/** The size limits of the contract. A request over one of them gets `too_large`. */
export const CLOUD_REMOTE_LIMITS = {
  /** The JSON body of a request, apart from the inline file. */
  requestBodyBytes: 1 * MIB,
  /** A file that `PUT /vms/{id}/files` takes inline (base64 in the JSON body), decoded. */
  inlineFileBytes: 5 * MIB,
  /** A file that an upload target takes: the largest image bundle (`sandbox_bundle_bytes`). */
  uploadFileBytes: 2 * 1024 * MIB,
  /** A shell command line. */
  commandBytes: 64 * 1024,
  /** The stdin of a command. */
  stdinBytes: 1 * MIB,
  /** The stdout, and also the stderr, of a command: the service keeps the end. */
  outputBytes: 1 * MIB,
  /** The time of a command. A command longer than `syncExecS` runs as a job. */
  execTimeoutS: 3600,
  syncExecS: 240,
  /** The time to live of a VM. */
  vmTtlS: 12 * 3600,
  labels: 16,
  labelKeyChars: 63,
  labelValueChars: 256,
  egressHosts: 64,
  listItems: 500,
  /** The gzip tar of a repository for a build. */
  repositoryBytes: 200 * MIB,
  /** The JSON of the redacted cases of a build. */
  casesBytes: 20 * MIB,
  buildCases: 20,
  buildMinutes: 60,
  buildUsd: 20,
  buildLogTailBytes: 64 * 1024,
  /** The args, the schema, and also each example, of a simulated call, as JSON. */
  simulateValueBytes: 256 * 1024,
  simulateExamples: 8,
  /** The result of a simulated call, as JSON. */
  simulateResultBytes: 256 * 1024,
} as const;

/** The closed list of error codes, with the HTTP status of each. A client knows each one. */
export const CLOUD_REMOTE_ERROR_STATUS = {
  /** The key is missing, unknown or revoked. */
  unauthorized: 401,
  /** The key has no scope for this endpoint (`cloud:vms`). */
  forbidden_scope: 403,
  /** No such resource for this organization, or the remote services are off for it. */
  not_found: 404,
  /** A quota of the organization is reached (`quota` says which); `retryAfterS` when it resets. */
  quota_exceeded: 429,
  /** The spend budget of the organization for builds or simulated calls is used. */
  budget_exceeded: 402,
  /** This service (vms, builds or simulate) is not on for the organization. */
  service_off: 403,
  /** A value is over a size limit of {@link CLOUD_REMOTE_LIMITS}. */
  too_large: 413,
  /** The request does not match the contract, or the resource is not in a state for it. */
  invalid: 400,
} as const;

export type CloudRemoteErrorCode = keyof typeof CLOUD_REMOTE_ERROR_STATUS;

export const CLOUD_REMOTE_ERROR_CODES = Object.keys(
  CLOUD_REMOTE_ERROR_STATUS,
) as CloudRemoteErrorCode[];

/**
 * An opaque id that Cloud mints. A client stores it and sends it back, and never parses it. It is
 * never the id of the service that runs the VM.
 */
export const opaqueIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,128}$/, "An id is 1 to 128 letters, digits, '_' or '-'.");

/** The `Idempotency-Key` header of each POST that creates something or spends. */
export const idempotencyKeySchema = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);

/** The `User-Agent` header of the open-source console: `ratel-console/<version> (oss)`. */
export const consoleUserAgentSchema = z
  .string()
  .regex(/^ratel-console\/\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)? \(oss\)$/);

/** A time in ISO 8601 with its zone. */
export const timestampSchema = z.iso.datetime({ offset: true });

/** A hex SHA-256 digest. */
export const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

/** The hosts where a transfer target may be plain `http:`: a Cloud on the same machine (dev). */
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Where the client sends or gets the bytes of a large file, with no Ratel key: an HTTPS request
 * with these headers. The URL is opaque and its host is not the Cloud host. Only a loopback host
 * may be `http:`, for a Cloud in development; the client also refuses an `http:` target when
 * `RATEL_CLOUD_URL` itself is not on a loopback host.
 */
export const transferTargetSchema = z.object({
  url: z
    .url({ protocol: /^https?$/ })
    .refine(isHttpsOrLoopback, "A transfer target is https, or http on a loopback host."),
  method: z.enum(["PUT", "GET"]),
  headers: z.record(z.string(), z.string()).default({}),
  expiresAt: timestampSchema,
});

export type TransferTarget = z.infer<typeof transferTargetSchema>;

/** A quota of the organization, as `GET /account` and `quota_exceeded` give it. */
export const quotaSchema = z.object({
  /** For example `vm_seconds_per_month`, `concurrent_vms`, `vm_starts_per_day`. */
  name: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  max: z.number().nonnegative(),
  used: z.number().nonnegative(),
  /** When `used` goes back to 0; null for a quota of things at the same time. */
  resetsAt: timestampSchema.nullable(),
});

export type Quota = z.infer<typeof quotaSchema>;

/** The body of each answer that is not 2xx. */
export const cloudRemoteErrorSchema = z.object({
  error: z.object({
    code: z.enum(CLOUD_REMOTE_ERROR_CODES as [CloudRemoteErrorCode, ...CloudRemoteErrorCode[]]),
    /** For a person. It names no service that runs the VM. */
    message: z.string().min(1).max(1000),
    retryAfterS: z.number().int().positive().optional(),
    quota: quotaSchema.optional(),
  }),
});

export type CloudRemoteError = z.infer<typeof cloudRemoteErrorSchema>;

/** Any JSON value that is at most `maxBytes` when written as JSON. */
export function jsonAtMost(maxBytes: number) {
  return z.unknown().refine((value) => value !== undefined && jsonBytes(value) <= maxBytes, {
    message: `The value is more than ${maxBytes} bytes of JSON.`,
  });
}

/** A string of at most `maxBytes` bytes of UTF-8. */
export function textAtMost(maxBytes: number) {
  return z.string().refine((value) => utf8Bytes(value) <= maxBytes, {
    message: `The text is more than ${maxBytes} bytes.`,
  });
}

/** Whether the host of a parsed URL is this machine (`localhost`, `127.0.0.1`, `[::1]`). */
export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname);
}

function isHttpsOrLoopback(text: string): boolean {
  const url = new URL(text);
  return url.protocol === "https:" || isLoopbackHost(url.hostname);
}

function jsonBytes(value: unknown): number {
  return utf8Bytes(JSON.stringify(value) ?? "");
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}
