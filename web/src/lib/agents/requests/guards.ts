/**
 * The loop guards of agent-to-agent requests (spec 3.3): a hop limit on a chain of requests and a
 * rate limit per sending agent. Pure: the store gives the counts.
 */

/** A chain of requests stops here: a request with a higher hop is refused. */
export const MAX_HOPS = 3;

/** At most this many requests per sending agent in `RATE_WINDOW_MS`. */
export const RATE_LIMIT = 10;
export const RATE_WINDOW_MS = 10 * 60_000;

export type GuardVerdict =
  | { ok: true }
  | { ok: false; error: "hop_limit" | "rate_limit"; message: string };

/**
 * The hop of a new request: one more than the request that opened the sending thread, or 1 when
 * a person or a routine opened it.
 */
export function nextHop(inboundHop: number | null): number {
  return (inboundHop ?? 0) + 1;
}

export function checkGuards(input: { hop: number; sentInWindow: number }): GuardVerdict {
  if (input.hop > MAX_HOPS) {
    return {
      ok: false,
      error: "hop_limit",
      message: `This request would be hop ${input.hop} of a chain of agent requests; the limit is ${MAX_HOPS}. Answer with what you have.`,
    };
  }
  if (input.sentInWindow >= RATE_LIMIT) {
    return {
      ok: false,
      error: "rate_limit",
      message: `This agent sent ${RATE_LIMIT} requests in the last ${RATE_WINDOW_MS / 60_000} minutes, the limit. Answer with what you have, or try later.`,
    };
  }
  return { ok: true };
}
