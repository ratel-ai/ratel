/** `redirect()`, `notFound()` and the like, and an interrupted prerender. */
const NEXT_PREFIX = "NEXT_";
/** The other digests that Next's `unstable_rethrow` treats as control flow (Next 16.5). */
const NEXT_SIGNALS: ReadonlySet<string> = new Set([
  // `connection()`, `headers()` and the like reject with it when the prerender ends.
  "HANGING_PROMISE_REJECTION",
  // A request read that makes a static render dynamic.
  "DYNAMIC_SERVER_USAGE",
  // A client component that leaves the server render.
  "BAILOUT_TO_CLIENT_SIDE_RENDERING",
]);

/**
 * The digest of an error that Next throws as control flow, else undefined: a real error has no
 * digest, or a hash. The digests are named here, so a file that runs without Next can load this;
 * the test holds them against Next's own errors.
 */
export function controlFlowDigest(error: unknown): string | undefined {
  const digest = (error as { digest?: unknown } | null | undefined)?.digest;
  if (typeof digest !== "string") return undefined;
  return digest.startsWith(NEXT_PREFIX) || NEXT_SIGNALS.has(digest) ? digest : undefined;
}
