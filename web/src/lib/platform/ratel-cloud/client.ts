import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Logger } from "pino";
import type { z } from "zod";
import type { Config } from "@/config";
import {
  CLOUD_REMOTE_ENDPOINTS,
  type CloudRemoteEndpointName,
  type CloudRemoteErrorCode,
  cloudRemoteErrorSchema,
  cloudRemotePath,
  type Quota,
  type TransferTarget,
} from "@/lib/contracts/cloud-remote";
import { getLogger } from "@/lib/platform/logger";
import webPackage from "../../../../package.json";

/**
 * The one client of the Ratel Cloud remote service (ADR-0015). A caller names an endpoint of
 * `CLOUD_REMOTE_ENDPOINTS`, never a URL. The client sends the bearer key only to the origin of
 * `RATEL_CLOUD_URL`, follows no redirect, puts a deadline on each call, adds an
 * `Idempotency-Key` to each endpoint that needs one, checks each request and each answer against
 * the contract, and gives each error code of the contract as a {@link RatelCloudError}. No log
 * line and no error message holds the key.
 */
export type RatelCloudClient = {
  call<N extends CloudRemoteEndpointName>(
    name: N,
    request?: RatelCloudCall<N>,
  ): Promise<AnswerOf<N>>;
  /**
   * Sends the bytes of a large file to an upload target. The target is a plain HTTPS URL of
   * another host: it gets no Ratel key.
   */
  upload(
    target: TransferTarget,
    body: AsyncIterable<Uint8Array> | Uint8Array,
    size: number,
  ): Promise<void>;
};

export type RatelCloudCall<N extends CloudRemoteEndpointName> = {
  /** The value of each `{name}` of the path. */
  ids?: Readonly<Record<string, string>>;
  body?: BodyOf<N>;
  query?: QueryOf<N>;
  /** The deadline of one try of this call; the client's deadline when absent. */
  timeoutMs?: number;
};

export type RatelCloudClientOptions = {
  apiKey: string;
  /** `RATEL_CLOUD_URL`. Only its origin is used. */
  baseUrl: string;
  fetch?: typeof fetch;
  /** The deadline of one try of a call. */
  timeoutMs?: number;
  /** The wait before a call goes again after a lost connection or a 5xx. */
  retryMs?: number;
  logger?: Pick<Logger, "warn">;
};

type Endpoints = typeof CLOUD_REMOTE_ENDPOINTS;
type BodyOf<N extends CloudRemoteEndpointName> = Endpoints[N] extends {
  body: infer S extends z.ZodType;
}
  ? z.input<S>
  : never;
type QueryOf<N extends CloudRemoteEndpointName> = Endpoints[N] extends {
  query: infer S extends z.ZodType;
}
  ? z.input<S>
  : never;
export type AnswerOf<N extends CloudRemoteEndpointName> = Endpoints[N]["response"] extends z.ZodType
  ? z.output<Endpoints[N]["response"]>
  : undefined;

/** The `User-Agent` of each request: Cloud records which consoles still call `v1`. */
export const RATEL_CONSOLE_USER_AGENT = `ratel-console/${webPackage.version} (oss)`;

const DEFAULT_TIMEOUT_MS = 30_000;
/** A lost connection or a 5xx goes again. Each endpoint is safe to send again: a POST has its key. */
const ATTEMPTS = 3;

/** Ratel Cloud refused the call with a code of the contract. */
export class RatelCloudError extends Error {
  constructor(
    readonly code: CloudRemoteErrorCode,
    readonly status: number,
    message: string,
    readonly retryAfterS: number | null = null,
    readonly quota: Quota | null = null,
  ) {
    super(message);
    this.name = "RatelCloudError";
  }
}

/** Ratel Cloud did not answer, or did not answer as the contract says (a 5xx, a redirect, a bad body). */
export class RatelCloudUnavailable extends Error {
  /** True for a lost connection, a deadline or a 5xx: the same call can work again. */
  readonly transient: boolean;
  constructor(message: string, options: ErrorOptions & { transient?: boolean } = {}) {
    super(message, options);
    this.name = "RatelCloudUnavailable";
    this.transient = options.transient ?? false;
  }
}

const clients = new Map<string, RatelCloudClient>();

/** The client of the configured Ratel Cloud, or null when no key is set: then nothing calls Cloud. */
export function ratelCloudClient(config: Config["ratelCloud"]): RatelCloudClient | null {
  if (!config.apiKey) return null;
  const key = JSON.stringify([config.apiKey, config.url]);
  const known = clients.get(key);
  if (known) return known;
  const client = createRatelCloudClient({ apiKey: config.apiKey, baseUrl: config.url });
  clients.set(key, client);
  return client;
}

export function createRatelCloudClient(options: RatelCloudClientOptions): RatelCloudClient {
  const origin = new URL(options.baseUrl).origin;
  const doFetch = options.fetch ?? fetch;
  const logger = options.logger ?? getLogger("ratel-cloud/client");
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retryMs = options.retryMs ?? 1000;

  async function once(
    name: CloudRemoteEndpointName,
    init: RequestInit,
    url: URL,
    deadlineMs: number,
  ) {
    try {
      return await doFetch(url, {
        ...init,
        redirect: "manual",
        signal: AbortSignal.timeout(deadlineMs),
      });
    } catch (error) {
      logger.warn({ endpoint: name, error_type: errorType(error) }, "ratel cloud call lost");
      throw new RatelCloudUnavailable("Ratel Cloud did not answer.", {
        cause: error,
        transient: true,
      });
    }
  }

  return {
    async call(name, request = {}) {
      const endpoint: EndpointShape = CLOUD_REMOTE_ENDPOINTS[name];
      const url = new URL(cloudRemotePath(name, request.ids), origin);
      if (endpoint.query) {
        const query = checked(name, "query", endpoint.query, request.query);
        for (const [key, value] of Object.entries(query as Record<string, unknown>)) {
          for (const item of Array.isArray(value) ? value : [value]) {
            if (item !== undefined) url.searchParams.append(key, String(item));
          }
        }
      }
      const headers: Record<string, string> = {
        authorization: `Bearer ${options.apiKey}`,
        accept: "application/json",
        "user-agent": RATEL_CONSOLE_USER_AGENT,
      };
      // One key for all tries of this call, so Cloud does the work once.
      if (endpoint.idempotent) headers["idempotency-key"] = randomUUID();
      let body: string | undefined;
      if (endpoint.body) {
        body = JSON.stringify(checked(name, "body", endpoint.body, request.body));
        headers["content-type"] = "application/json";
      }
      const init: RequestInit = { method: endpoint.method, headers, body };
      for (let attempt = 1; ; attempt++) {
        let failure: Error;
        try {
          const response = await once(name, init, url, request.timeoutMs ?? timeoutMs);
          return (await answerOf(name, endpoint, response)) as never;
        } catch (error) {
          if (!(error instanceof RatelCloudUnavailable) || !error.transient) throw error;
          failure = error;
        }
        if (attempt >= ATTEMPTS) throw failure;
        await sleep(retryMs);
      }
    },

    async upload(target, body, size) {
      // Only the headers of the target: no Ratel key, no header of the Cloud calls.
      const headers = { ...target.headers, "content-length": String(size) };
      let response: Response;
      try {
        response = await doFetch(target.url, {
          method: target.method,
          headers,
          body: body instanceof Uint8Array ? body : (body as unknown as BodyInit),
          duplex: "half",
          redirect: "manual",
          signal: AbortSignal.timeout(Math.max(timeoutMs, 10 * 60_000)),
        } as RequestInit);
      } catch (error) {
        logger.warn(
          { endpoint: "upload", error_type: errorType(error) },
          "ratel cloud upload lost",
        );
        throw new RatelCloudUnavailable("The upload target did not answer.", { cause: error });
      }
      await response.body?.cancel();
      if (!response.ok) {
        logger.warn({ endpoint: "upload", status: response.status }, "ratel cloud upload refused");
        throw new RatelCloudUnavailable(
          `The upload target refused the file (status ${response.status}).`,
        );
      }
    },
  };
}

type EndpointShape = {
  method: string;
  idempotent: boolean;
  status: number;
  body?: z.ZodType;
  query?: z.ZodType;
  response: z.ZodType | null;
};

/** A request that does not match the contract does not leave the install. */
function checked(name: string, part: string, schema: z.ZodType, value: unknown): unknown {
  const parsed = schema.safeParse(value ?? {});
  if (parsed.success) return parsed.data;
  const where = parsed.error.issues[0]?.path.join(".") || part;
  throw new RatelCloudError(
    "invalid",
    400,
    `The ${part} of ${name} does not match the contract (${where}).`,
  );
}

async function answerOf(
  name: string,
  endpoint: EndpointShape,
  response: Response,
): Promise<unknown> {
  const { status } = response;
  if (status >= 300 && status < 400) {
    await response.body?.cancel();
    throw new RatelCloudUnavailable(
      `Ratel Cloud answered ${name} with a redirect (status ${status}). Set RATEL_CLOUD_URL to the address of Ratel Cloud itself.`,
    );
  }
  if (response.ok) {
    if (!endpoint.response) {
      await response.body?.cancel();
      return undefined;
    }
    const parsed = endpoint.response.safeParse(await jsonOf(response));
    if (parsed.success) return parsed.data;
    throw new RatelCloudUnavailable(
      `The answer of Ratel Cloud to ${name} does not match the contract.`,
    );
  }
  const error = cloudRemoteErrorSchema.safeParse(await jsonOf(response));
  if (status < 500 && error.success) {
    const { code, message, retryAfterS, quota } = error.data.error;
    const retryAfter = retryAfterS ?? retryAfterOf(response);
    throw new RatelCloudError(code, status, message, retryAfter, quota ?? null);
  }
  throw new RatelCloudUnavailable(`Ratel Cloud failed ${name} (status ${status}).`, {
    transient: status >= 500,
  });
}

function retryAfterOf(response: Response): number | null {
  const value = Number(response.headers.get("retry-after"));
  return Number.isFinite(value) && value > 0 ? value : null;
}

async function jsonOf(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function errorType(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}
