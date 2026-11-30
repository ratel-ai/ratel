import { createHmac, timingSafeEqual } from "node:crypto";
import { SecretBoxError } from "@/lib/platform/secret-box";

/**
 * Slack signs each request it sends with the app's signing secret: `v0=` and the HMAC-SHA256, in
 * hex, of `v0:<timestamp>:<raw body>`. A request signed more than five minutes from now is a
 * replay, and is refused like a wrong signature.
 */
export const MAX_AGE_SECONDS = 300;

export interface SignedRequest {
  /** The raw body, as Slack sent it: a parsed and joined body does not match. */
  body: string;
  /** `X-Slack-Request-Timestamp`. */
  timestamp: string;
  /** `X-Slack-Signature`. */
  signature: string;
}

export interface VerifyDeps {
  /** The organizations whose live connection is this workspace. */
  organizationsOfTeam(teamId: string): Promise<string[]>;
  /** Their app's signing secret; null for none. Never logged. */
  signingSecret(organizationId: string): Promise<string | null>;
  now(): Date;
}

export type Verified =
  | { ok: true; teamId: string; organizationIds: string[] }
  | { ok: false; status: 401 };

const REFUSED = { ok: false, status: 401 } as const;
const SIGNATURE = /^v0=[0-9a-f]{64}$/;
const TIMESTAMP = /^\d{1,12}$/;

/**
 * Whether Slack sent this request, for one of the organizations that connected its workspace.
 * The team id read before the check only picks the secrets to try: nothing else of the body is
 * trusted until one of them matches. `organizationIds` keeps only the ones whose secret matched.
 */
export async function verifySlackRequest(
  body: string,
  headers: Headers,
  deps: VerifyDeps,
): Promise<Verified> {
  const signed = {
    body,
    timestamp: headers.get("x-slack-request-timestamp") ?? "",
    signature: headers.get("x-slack-signature") ?? "",
  };
  const teamId = teamOf(body);
  if (!teamId) return REFUSED;
  const now = deps.now();
  const organizationIds: string[] = [];
  for (const organizationId of await deps.organizationsOfTeam(teamId)) {
    const secret = await openedSecret(organizationId, deps);
    if (secret && slackSignatureValid(signed, secret, now)) organizationIds.push(organizationId);
  }
  return organizationIds.length > 0 ? { ok: true, teamId, organizationIds } : REFUSED;
}

/** The signature check alone, in constant time. */
export function slackSignatureValid(
  { body, timestamp, signature }: SignedRequest,
  secret: string,
  now: Date,
): boolean {
  if (!TIMESTAMP.test(timestamp) || !SIGNATURE.test(signature)) return false;
  const age = Math.floor(now.getTime() / 1000) - Number(timestamp);
  if (Math.abs(age) > MAX_AGE_SECONDS) return false;
  const expected = createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex");
  return timingSafeEqual(Buffer.from(`v0=${expected}`), Buffer.from(signature));
}

/**
 * The workspace a request names: `team_id` of a slash command's form or of an Events API JSON
 * body, or `team.id` of an interaction's `payload`.
 */
function teamOf(body: string): string | null {
  if (body.trimStart().startsWith("{")) {
    try {
      const team = (JSON.parse(body) as { team_id?: unknown } | null)?.team_id;
      return typeof team === "string" && team ? team : null;
    } catch {
      return null;
    }
  }
  const form = new URLSearchParams(body);
  const direct = form.get("team_id");
  if (direct) return direct;
  const payload = form.get("payload");
  if (!payload) return null;
  try {
    const team = (JSON.parse(payload) as { team?: { id?: unknown } } | null)?.team;
    return typeof team?.id === "string" && team.id ? team.id : null;
  } catch {
    return null;
  }
}

/** A saved secret that this key cannot open is none: the admin must save the app again. */
async function openedSecret(organizationId: string, deps: VerifyDeps): Promise<string | null> {
  try {
    return await deps.signingSecret(organizationId);
  } catch (error) {
    if (error instanceof SecretBoxError) return null;
    throw error;
  }
}
