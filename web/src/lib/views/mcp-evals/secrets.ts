import { type SealedSecretsKey, sealSecret, unsealSecret } from "@/lib/platform/sealed-secrets";
import { secretNameSchema } from "../sandboxes/domain/config";
import { serverSandboxName } from "../sandboxes/domain/server-image";
import type { SecretStore } from "../sandboxes/ports/secret-store";

/**
 * The secrets of an eval profile. They are sealed in the table of the sandbox secrets, at the level
 * of the server, and bound to it. An eval opens this level only. A secret of the project with the
 * same name is not a value for it: it can be the one of production.
 */
export type ProfileSecretsDeps = {
  secrets: SecretStore;
  sealingKey: () => SealedSecretsKey;
};

export type ProfileSecretValues =
  | { ok: true; values: Record<string, string> }
  | { ok: false; missing: string[]; message: string };

export type SetSecretResult =
  | { ok: true }
  | { ok: false; reason: "invalid_name" | "invalid_value" | "not_configured"; message: string };

const MAX_VALUE_BYTES = 32 * 1024;
/** A shorter value would hide common words in each result when it is redacted. */
const MIN_VALUE_CHARS = 4;

export async function openProfileSecrets(
  projectId: string,
  serverId: string,
  names: readonly string[],
  deps: ProfileSecretsDeps,
): Promise<ProfileSecretValues> {
  if (names.length === 0) return { ok: true, values: {} };
  const sealing = deps.sealingKey();
  if (!sealing.ok) return { ok: false, missing: [], message: sealing.message };
  const sandboxName = serverSandboxName(serverId);
  const rows = await deps.secrets.readSealed(projectId, names, sandboxName);
  const values: Record<string, string> = {};
  for (const row of rows) {
    // `readSealed` gives the project level too. It is left out here, always.
    if (row.sandboxName !== sandboxName) continue;
    try {
      values[row.name] = unsealSecret(
        sealing.key,
        { projectId, name: row.name, sandboxName },
        row.sealedValue,
      );
    } catch {
      // A value that does not open is a value that is not set.
    }
  }
  const missing = names.filter((name) => values[name] === undefined);
  if (missing.length === 0) return { ok: true, values };
  return {
    ok: false,
    missing,
    message: `The eval profile needs ${missing.join(", ")}. A person sets ${missing.length === 1 ? "it" : "them"} on the page of the server. A secret of the project is not used.`,
  };
}

/** Which of these names have a value at the level of the server. No value is read. */
export async function setSecretNames(
  projectId: string,
  serverId: string,
  { secrets }: Pick<ProfileSecretsDeps, "secrets">,
): Promise<Set<string>> {
  return new Set(
    (await secrets.list(projectId, serverSandboxName(serverId))).map(({ name }) => name),
  );
}

export async function setProfileSecret(
  owner: { projectId: string; serverId: string; name: string; by: string },
  value: string,
  deps: ProfileSecretsDeps,
): Promise<SetSecretResult> {
  const name = secretNameSchema.safeParse(owner.name);
  if (!name.success) {
    const message = name.error.issues[0]?.message ?? "The name is not valid.";
    return { ok: false, reason: "invalid_name", message };
  }
  if (
    value.length < MIN_VALUE_CHARS ||
    Buffer.byteLength(value) > MAX_VALUE_BYTES ||
    /[\r\n\0]/.test(value)
  ) {
    const message = `Give a value of one line, from ${MIN_VALUE_CHARS} characters to 32 KB.`;
    return { ok: false, reason: "invalid_value", message };
  }
  const sealing = deps.sealingKey();
  if (!sealing.ok) return { ok: false, reason: "not_configured", message: sealing.message };
  const sandboxName = serverSandboxName(owner.serverId);
  const sealed = sealSecret(
    sealing.key,
    { projectId: owner.projectId, name: name.data, sandboxName },
    value,
  );
  await deps.secrets.set(owner.projectId, name.data, sealed, owner.by, sandboxName);
  return { ok: true };
}
