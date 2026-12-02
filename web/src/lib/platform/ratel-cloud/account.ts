import type { AccountResponse, RatelCloudClient } from "@/lib/contracts/cloud-remote";

/** The answer of `GET /account`, or the error of the read: a refused key or a Cloud that did not answer. */
export type RatelCloudAccountRead =
  | { ok: true; account: AccountResponse }
  | { ok: false; error: unknown };

export type ReadRatelCloudAccountOptions = {
  /** How long an answer is kept. Default one minute; 0 reads again each time. */
  ttlMs?: number;
  now?: () => number;
};

/** The deadline of one try of `GET /account`: the console and each build wait for it. */
export const ACCOUNT_TIMEOUT_MS = 5_000;
/** How long a failed read is kept: while Cloud is down, no caller waits for it again. */
export const ACCOUNT_FAILURE_TTL_MS = 15_000;
const ACCOUNT_TTL_MS = 60_000;

type Kept = { promise: Promise<RatelCloudAccountRead>; at?: number; read?: RatelCloudAccountRead };

/** The reads of `GET /account`, by client. */
const kept = new WeakMap<RatelCloudClient, Kept>();

/**
 * `GET /account` of the key of `client` (ADR-0015), with a deadline of {@link ACCOUNT_TIMEOUT_MS}
 * for each try. Reads at the same time share one call. An answer is kept for `ttlMs`, a failure
 * for {@link ACCOUNT_FAILURE_TTL_MS}. It never throws.
 */
export async function readRatelCloudAccount(
  client: RatelCloudClient,
  options: ReadRatelCloudAccountOptions = {},
): Promise<RatelCloudAccountRead> {
  const now = options.now ?? Date.now;
  const last = kept.get(client);
  if (last) {
    if (!last.read || last.at === undefined) return last.promise;
    const ttlMs = last.read.ok ? (options.ttlMs ?? ACCOUNT_TTL_MS) : ACCOUNT_FAILURE_TTL_MS;
    if (now() - last.at < ttlMs) return last.read;
  }
  const entry: Kept = {
    promise: client.call("getAccount", { timeoutMs: ACCOUNT_TIMEOUT_MS }).then(
      (account): RatelCloudAccountRead => ({ ok: true, account }),
      (error: unknown): RatelCloudAccountRead => ({ ok: false, error }),
    ),
  };
  kept.set(client, entry);
  const read = await entry.promise;
  entry.read = read;
  entry.at = now();
  return read;
}
