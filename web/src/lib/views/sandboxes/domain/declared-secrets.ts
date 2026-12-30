import { secretNamesOf } from "./config";
import type { SandboxVersion } from "./version";

/**
 * The secret names of the version that runs by name, or of the newest one on its way, then the names
 * that a newer version of a pull request adds. `versions` is newest first.
 */
export function declaredSecrets(
  versions: ReadonlyArray<Pick<SandboxVersion, "config" | "onlyById">>,
): string[] {
  const merged = versions.find(({ onlyById }) => !onlyById);
  const read = [merged, versions[0]].filter((one) => one !== undefined);
  return [...new Set(read.flatMap(({ config }) => secretNamesOf(config)))];
}
