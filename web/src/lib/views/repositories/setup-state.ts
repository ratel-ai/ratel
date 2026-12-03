import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * The `state` of the App's install link: who started the install, for which project, until when.
 * GitHub sends it back to the setup URL unchanged. It is signed, so nobody can name another
 * project or person, and it expires after {@link SETUP_STATE_TTL_MS}.
 */
export type SetupState = {
  projectId: string;
  userId: string;
  expiresAt: number;
  /** Where to send the person after the setup, as asked; `safeReturnTo` checks it. */
  returnTo: string | null;
};

export const SETUP_STATE_TTL_MS = 10 * 60_000;

/** Separates this signature from any other use of the same secret. */
const PURPOSE = "ratel.github.setup-state.v1";

/** A state for `projectId` and `userId` (and `returnTo`), valid for 10 minutes from `now`. */
export function signSetupState(
  input: { projectId: string; userId: string; returnTo?: string | null },
  secret: string,
  now: number = Date.now(),
): string {
  const payload = {
    p: input.projectId,
    u: input.userId,
    e: now + SETUP_STATE_TTL_MS,
    n: randomBytes(9).toString("base64url"),
    ...(input.returnTo ? { r: input.returnTo } : {}),
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(body, secret)}`;
}

/** The state, or null when it is malformed, its signature is wrong, or it expired. */
export function verifySetupState(
  state: string | null | undefined,
  secret: string,
  now: number = Date.now(),
): SetupState | null {
  if (!state) return null;
  const [body, signature, ...rest] = state.split(".");
  if (!body || !signature || rest.length > 0) return null;
  const expected = Buffer.from(sign(body, secret));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let payload: { p?: unknown; u?: unknown; e?: unknown; r?: unknown };
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  const { p, u, e, r } = payload;
  if (typeof p !== "string" || typeof u !== "string" || typeof e !== "number") return null;
  if (e <= now) return null;
  return { projectId: p, userId: u, expiresAt: e, returnTo: typeof r === "string" ? r : null };
}

function sign(body: string, secret: string): string {
  return createHmac("sha256", secret).update(`${PURPOSE}.${body}`).digest("base64url");
}
