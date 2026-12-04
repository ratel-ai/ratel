/**
 * The Configuration page of a sandbox: where the value of each declared secret comes from, and
 * the tools of a version by mode. Pure: the client imports it.
 */
import type { ToolMode } from "./domain/contract";
import type { SandboxDetailModel } from "./page-model";
import type { SecretSource } from "./secret-values";

/** The modes in the order the page shows them: the ones that reach real services first. */
const MODE_ORDER: readonly ToolMode[] = ["live", "recorded", "simulated"];

/**
 * Where the value of a secret comes from. The page knows each name the newest version declares,
 * and the sandbox values of the others; a name of an older version that has neither is unknown.
 */
export function secretSourceOf(
  name: string,
  secrets: SandboxDetailModel["secrets"],
  undeclared: SandboxDetailModel["undeclared"],
): SecretSource | null {
  const declared = secrets.find((secret) => secret.name === name);
  if (declared) return declared.source;
  return undeclared.some((secret) => secret.name === name) ? "sandbox" : null;
}

/** The tools of a version grouped by mode, live first, each group in the order of `ratel.yaml`. */
export function toolGroupsOf(
  tools: ReadonlyArray<{ name: string; mode: ToolMode }>,
): Array<{ mode: ToolMode; tools: string[] }> {
  return MODE_ORDER.flatMap((mode) => {
    const names = tools.filter((tool) => tool.mode === mode).map((tool) => tool.name);
    return names.length > 0 ? [{ mode, tools: names }] : [];
  });
}
