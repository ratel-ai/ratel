import { createHmac } from "node:crypto";
import { signSetupState, verifySetupState } from "../setup-state";
import type { ConversionResult, CreatedGitHubApp } from "./manifest";

/**
 * The two ends of the manifest flow around GitHub. The `state` names the project and the person
 * who started it, signed with a key derived from `RATEL_SECRET_KEY` (the key that seals the App's
 * credentials, so without it the flow does not start). It expires after 10 minutes, as the install
 * link's.
 */

/** Separates the manifest state from the install link's, which the App's client secret signs. */
const PURPOSE = "ratel.github.manifest-state.v1";

export function manifestStateSecret(secretKey: string): string {
  return createHmac("sha256", secretKey).update(PURPOSE).digest("base64url");
}

export function signManifestState(
  input: { projectId: string; userId: string },
  secretKey: string,
  now?: number,
): string {
  return signSetupState(input, manifestStateSecret(secretKey), now);
}

export type ManifestCallbackDeps = {
  /** `RATEL_SECRET_KEY`; unset, every callback is refused. */
  secretKey: string | undefined;
  /** Whether the person is an admin of the project's organization. */
  isAdmin: (userId: string, projectId: string) => Promise<boolean>;
  convert: (code: string) => Promise<ConversionResult>;
  save: (app: CreatedGitHubApp, userId: string) => Promise<void>;
  now?: number;
};

export type ManifestCallbackResult =
  | { ok: true; projectId: string; app: CreatedGitHubApp }
  | {
      ok: false;
      status: 400 | 401 | 403 | 502;
      reason: "no_key" | "bad_state" | "signed_out" | "other_user" | "not_admin" | "github";
    };

/**
 * GitHub sent the admin back with `code` and `state`: check who they are, trade the code, store the
 * App. The code is used only after the state and the person pass, so a stolen link does nothing.
 */
export async function completeManifest(
  input: { state: string | null; code: string | null; sessionUserId: string | null },
  deps: ManifestCallbackDeps,
): Promise<ManifestCallbackResult> {
  if (!deps.secretKey) return { ok: false, status: 400, reason: "no_key" };
  const state = verifySetupState(input.state, manifestStateSecret(deps.secretKey), deps.now);
  if (!state) return { ok: false, status: 400, reason: "bad_state" };
  if (!input.sessionUserId) return { ok: false, status: 401, reason: "signed_out" };
  if (input.sessionUserId !== state.userId) return { ok: false, status: 403, reason: "other_user" };
  if (!(await deps.isAdmin(state.userId, state.projectId))) {
    return { ok: false, status: 403, reason: "not_admin" };
  }
  const converted = await deps.convert(input.code ?? "");
  if (!converted.ok) {
    return converted.reason === "bad_code"
      ? { ok: false, status: 400, reason: "bad_state" }
      : { ok: false, status: 502, reason: "github" };
  }
  await deps.save(converted.app, state.userId);
  return { ok: true, projectId: state.projectId, app: converted.app };
}
