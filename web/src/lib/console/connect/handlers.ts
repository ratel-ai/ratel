import { flowHref } from "@/lib/console/onboarding/flow/walk";
import type { ApiKeyRecord, IssueApiKeyInput } from "@/lib/platform/api-key-actions";
import { clientAddress } from "@/lib/platform/http/client-address";
import type { TokenBucketRateLimiter } from "@/lib/platform/rate-limit";
import { grantScopes } from "./access";
import {
  CONNECT_TTL_MS,
  connectKeyName,
  DEVICE_POLL_INTERVAL_S,
  generateDeviceCode,
  generateUserCode,
  hashConnectSecret,
  parseConnectCode,
  parseDeviceCode,
  parseHost,
  parseProjectName,
} from "./codes";
import type { ConnectGrant, ConnectGrantKind, NewConnectGrant } from "./schema";

/**
 * The public routes of `ratel connect` (contract v1), with their effects passed in:
 *
 * - `POST /api/v1/connect/claim {code}`: a connect code for the project's ingest key.
 * - `POST /api/v1/connect/device {client, host, name?}`: start the device flow (RFC 8628). `name`
 *   is the project's name the CLI suggests, put in the link to /connect.
 * - `POST /api/v1/connect/device/token {deviceCode}`: poll it; the key once a person approved.
 *
 * Each answers 404 while `agentConnect` is off for everyone, before it reads anything. The key in a
 * 200 is issued through the console's own path (`issueProjectApiKey`) and is the only place the
 * plaintext appears: never in an error, a log line or the grant row.
 */

export type ConnectProject = { id: string; name: string; organizationId: string };

export interface ConnectLimiters {
  /** Claims from one address. */
  claimPerSource: TokenBucketRateLimiter;
  /** Claims of one code (by its hash). */
  claimPerCode: TokenBucketRateLimiter;
  /** Device requests from one address. */
  devicePerSource: TokenBucketRateLimiter;
  /** Polls of one device code. */
  tokenPerDevice: TokenBucketRateLimiter;
}

export interface ConnectRouteDeps {
  now(): Date;
  /** This install's origin (`BASE_URL`). */
  baseUrl: string;
  offForAll(): boolean;
  enabledFor(project: ConnectProject): Promise<boolean>;
  /** Whether the onboarding flow is on for the project, so the answer links to it. */
  onboardingFor?(project: ConnectProject): Promise<boolean>;
  findBySecret(secretHash: string, kind: ConnectGrantKind): Promise<ConnectGrant | null>;
  lock(
    secretHash: string,
    kind: ConnectGrantKind,
    input: { now: Date; usedFrom: string; host: string | null },
  ): Promise<ConnectGrant | null>;
  release(grant: ConnectGrant): Promise<void>;
  recordKey(grantId: string, apiKeyId: string): Promise<void>;
  /** The `api_key_created` product event the API keys page sends; never fails the claim. */
  /** `access`: what the key may do, for the event ("push" when it may push sandboxes). */
  trackKeyCreated(
    project: ConnectProject,
    keyPrefix: string,
    access: "ingest" | "push",
  ): Promise<void>;
  insert(input: NewConnectGrant): Promise<ConnectGrant>;
  getProject(id: string): Promise<ConnectProject | null>;
  issueKey(
    input: IssueApiKeyInput,
  ): Promise<{ ok: true; plaintext: string; record: ApiKeyRecord } | { ok: false; error: string }>;
  limiters: ConnectLimiters;
  logWarn(fields: Record<string, unknown>, message: string): void;
}

/** The 200 of a claim and of an approved device's token. */
export type ConnectIssued = {
  apiKey: string;
  baseUrl: string;
  tracesUrl: string;
  project: { id: string; name: string };
  traceUrlTemplate: string;
  /** The project's onboarding, while the flow is on for it: where the CLI says to continue. */
  onboardingUrl?: string;
};

const HEADERS = { "cache-control": "no-store" };
const MAX_BODY_BYTES = 4096;

const GONE = "This code was used or has expired. Create a new one in the Ratel console.";
const DEVICE_GONE = "This device request was used or has expired. Run ratel connect again.";

function json(status: number, body: Record<string, unknown>, headers: HeadersInit = {}): Response {
  return Response.json(body, { status, headers: { ...HEADERS, ...headers } });
}

const notFound = () => json(404, { error: "Not found" });

function limited(retryAfterSeconds: number): Response {
  return json(
    429,
    { error: "Too many requests. Wait and try again.", retryAfter: retryAfterSeconds },
    { "retry-after": String(retryAfterSeconds) },
  );
}

async function readBody(request: Request): Promise<Record<string, unknown> | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_BODY_BYTES) return null;
  const text = await request.text().catch(() => "");
  if (text.length > MAX_BODY_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * The key and where it goes: `baseUrl` is the API root (`RATEL_BASE_URL`, what the CLI and the
 * SDKs read), `tracesUrl` the OTLP endpoint, `traceUrlTemplate` a trace's page.
 */
export function connectedBody(
  baseUrl: string,
  apiKey: string,
  project: ConnectProject,
  options: { onboarding?: boolean } = {},
): ConnectIssued {
  const base = baseUrl.replace(/\/+$/, "");
  return {
    apiKey,
    baseUrl: `${base}/api/v1`,
    tracesUrl: `${base}/v1/traces`,
    project: { id: project.id, name: project.name },
    traceUrlTemplate: `${base}/project/${project.id}/traces/{traceId}`,
    ...(options.onboarding ? { onboardingUrl: `${base}${flowHref(project.id)}` } : {}),
  };
}

/** Whether the answer links to the onboarding; a failed read only drops the link. */
async function onboardingOn(project: ConnectProject, deps: ConnectRouteDeps): Promise<boolean> {
  try {
    return (await deps.onboardingFor?.(project)) === true;
  } catch {
    return false;
  }
}

/**
 * Lock the grant, issue the key and record it on the grant. A key that cannot be issued (the
 * organization is refused new keys, the project is full, the database failed) releases the lock,
 * so the same code works once that is fixed.
 */
async function issueFor(
  grant: ConnectGrant,
  project: ConnectProject,
  input: { secretHash: string; source: string; host: string | null },
  deps: ConnectRouteDeps,
): Promise<Response> {
  const now = deps.now();
  const locked = await deps.lock(input.secretHash, grant.kind, {
    now,
    usedFrom: input.source,
    host: input.host,
  });
  if (!locked) return json(410, { error: grant.kind === "code" ? GONE : DEVICE_GONE });
  let issued: Awaited<ReturnType<ConnectRouteDeps["issueKey"]>>;
  const scopes = grantScopes(grant.scopes);
  try {
    issued = await deps.issueKey({
      organizationId: project.organizationId,
      projectId: project.id,
      name: connectKeyName(locked.host ?? input.host, now),
      expiresAt: null,
      scopes,
      source: grant.kind === "code" ? "connect_code" : "connect_device",
    });
  } catch (err) {
    await deps.release(locked);
    deps.logWarn(
      { err, grant_id: grant.id, project_id: project.id },
      "ratel connect: issuing the key failed",
    );
    return json(500, { error: "The key could not be issued. Try again." });
  }
  if (!issued.ok) {
    await deps.release(locked);
    return json(403, { error: issued.error });
  }
  await deps.recordKey(grant.id, issued.record.id);
  const access = scopes.some((scope) => scope.startsWith("sandboxes:")) ? "push" : "ingest";
  await deps.trackKeyCreated(project, issued.record.keyPrefix, access);
  const onboarding = await onboardingOn(project, deps);
  return json(200, connectedBody(deps.baseUrl, issued.plaintext, project, { onboarding }));
}

/** POST /api/v1/connect/claim. */
export async function handleClaimRequest(
  request: Request,
  deps: ConnectRouteDeps,
): Promise<Response> {
  if (deps.offForAll()) return notFound();
  const source = clientAddress(request);
  const perSource = deps.limiters.claimPerSource.consume(source);
  if (!perSource.allowed) return limited(perSource.retryAfterSeconds);

  const body = await readBody(request);
  const code = parseConnectCode(body?.code);
  if (!code) {
    return json(400, { error: "That is not a connect code. It looks like RC-XXXXXXXX." });
  }
  const secretHash = hashConnectSecret(code);
  const perCode = deps.limiters.claimPerCode.consume(secretHash);
  if (!perCode.allowed) return limited(perCode.retryAfterSeconds);

  const grant = await deps.findBySecret(secretHash, "code");
  if (!grant?.projectId || grant.status !== "pending") return json(410, { error: GONE });
  if (grant.expiresAt.getTime() <= deps.now().getTime()) return json(410, { error: GONE });
  const project = await deps.getProject(grant.projectId);
  if (!project) return json(410, { error: GONE });
  if (!(await deps.enabledFor(project))) return notFound();

  return issueFor(grant, project, { secretHash, source, host: parseHost(body?.host) }, deps);
}

/** POST /api/v1/connect/device. */
export async function handleDeviceRequest(
  request: Request,
  deps: ConnectRouteDeps,
): Promise<Response> {
  if (deps.offForAll()) return notFound();
  const source = clientAddress(request);
  const perSource = deps.limiters.devicePerSource.consume(source);
  if (!perSource.allowed) return limited(perSource.retryAfterSeconds);

  const body = await readBody(request);
  const client = parseHost(body?.client);
  if (!body || !client) {
    return json(400, { error: 'Send {"client": "ratel-cli", "host": "<this machine>"}.' });
  }
  const now = deps.now();
  const deviceCode = generateDeviceCode();
  const userCode = generateUserCode();
  await deps.insert({
    kind: "device",
    secretHash: hashConnectSecret(deviceCode),
    userCode,
    client: client.slice(0, 64),
    host: parseHost(body.host),
    requestedFrom: source,
    createdAt: now,
    expiresAt: new Date(now.getTime() + CONNECT_TTL_MS),
  });
  const verificationUrl = `${deps.baseUrl.replace(/\/+$/, "")}/connect`;
  // The project's name the CLI suggests (its folder), for /connect to prefill. It is never stored.
  const name = parseProjectName(body.name);
  const nameParam = name ? `&name=${encodeURIComponent(name)}` : "";
  return json(200, {
    deviceCode,
    userCode,
    verificationUrl,
    verificationUrlComplete: `${verificationUrl}?code=${encodeURIComponent(userCode)}${nameParam}`,
    interval: DEVICE_POLL_INTERVAL_S,
    expiresIn: CONNECT_TTL_MS / 1000,
  });
}

/** POST /api/v1/connect/device/token. */
export async function handleDeviceTokenRequest(
  request: Request,
  deps: ConnectRouteDeps,
): Promise<Response> {
  if (deps.offForAll()) return notFound();
  const source = clientAddress(request);
  const body = await readBody(request);
  const deviceCode = parseDeviceCode(body?.deviceCode);
  if (!deviceCode) return json(400, { error: "That is not a device code." });
  const secretHash = hashConnectSecret(deviceCode);
  const perDevice = deps.limiters.tokenPerDevice.consume(secretHash);
  if (!perDevice.allowed) return limited(perDevice.retryAfterSeconds);

  const grant = await deps.findBySecret(secretHash, "device");
  if (!grant || grant.status === "used") return json(410, { error: DEVICE_GONE });
  if (grant.status === "denied") {
    return json(403, { status: "denied", error: "The request was denied in the console." });
  }
  if (grant.expiresAt.getTime() <= deps.now().getTime()) return json(410, { error: DEVICE_GONE });
  if (grant.status === "pending" || !grant.projectId) return json(428, { status: "pending" });

  const project = await deps.getProject(grant.projectId);
  if (!project) return json(410, { error: DEVICE_GONE });
  if (!(await deps.enabledFor(project))) return notFound();
  return issueFor(grant, project, { secretHash, source, host: grant.host }, deps);
}
