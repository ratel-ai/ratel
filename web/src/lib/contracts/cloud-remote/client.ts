import type { z } from "zod";
import type { CloudRemoteErrorCode, Quota, TransferTarget } from "./common";
import type { CLOUD_REMOTE_ENDPOINTS, CloudRemoteEndpointName } from "./endpoints";

/**
 * The shape of the one client of the Ratel Cloud remote service (ADR-0015), and its two errors.
 * The client itself is `lib/platform/ratel-cloud/client.ts`. The shape is here so that an adapter
 * of L0 (`lib/adapters/oss/remote-*.ts`) can take a client without an import of a higher layer.
 */
export type RatelCloudClient = {
  call<N extends CloudRemoteEndpointName>(
    name: N,
    request?: RatelCloudCall<N>,
  ): Promise<AnswerOf<N>>;
  /**
   * Sends the bytes of a large file to an upload target. The target is an HTTPS URL of another
   * host: it gets no Ratel key. An `http:` target is accepted only on a loopback host, for a
   * Cloud in development, and only when `RATEL_CLOUD_URL` is on a loopback host too.
   */
  upload(
    target: TransferTarget,
    body: AsyncIterable<Uint8Array> | Uint8Array,
    size: number,
  ): Promise<void>;
  /**
   * Gets the bytes of a large file from a download target, with the same rules as `upload`: no
   * Ratel key, and `http:` only on a loopback host. The stream ends with an error when the file
   * is not exactly `size` bytes.
   */
  download(target: TransferTarget, size: number): Promise<AsyncIterable<Uint8Array>>;
};

export type RatelCloudCall<N extends CloudRemoteEndpointName> = {
  /** The value of each `{name}` of the path. */
  ids?: Readonly<Record<string, string>>;
  body?: BodyOf<N>;
  query?: QueryOf<N>;
  /** The deadline of one try of this call; the client's deadline when absent. */
  timeoutMs?: number;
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
