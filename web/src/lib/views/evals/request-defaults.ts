import type { SandboxVersionSummary } from "@/lib/views/sandboxes";
import { newestByName } from "@/lib/views/sandboxes/domain/by-name";
import type { ParamMatrix } from "./domain/eval";
import type { SandboxPort } from "./experiments";

/**
 * The exception of the two key routes that start runs. A request there does not show which params a
 * person named: the CLI sends each default of its `ratel.yaml` as a param. So a value that is equal
 * to a declared default does not count as named, for each client, and the run says so in its note.
 *
 * Remove this module when a request can say which params a person named, and the CLI versions from
 * before that are not in use.
 */

/** The declared params whose default values do not count as named. */
export type RequestDefaults = SandboxVersionSummary["params"];

const LATEST_OF = 100;

/**
 * The declared params of the sandbox version that the request names: for the CLI, the one of its
 * `ratel.yaml`. An eval can run on another sandbox, with other defaults.
 */
export async function defaultsOfRequest(
  projectId: string,
  { sandboxVersion = "latest", sandbox }: { sandboxVersion?: string; sandbox?: string },
  sandboxes: Pick<SandboxPort, "getVersion" | "listVersions">,
): Promise<RequestDefaults> {
  if (sandboxVersion !== "latest") {
    return (await sandboxes.getVersion(projectId, sandboxVersion))?.params ?? [];
  }
  if (sandbox === undefined) return [];
  const versions = await sandboxes.listVersions(projectId, LATEST_OF);
  return newestByName(versions, sandbox)?.params ?? [];
}

/** The params of a request that count as named: with no value that is a default. */
export function namedParams(
  asked: Record<string, unknown>,
  defaults: RequestDefaults,
): Record<string, unknown> {
  const isDefault = (name: string, value: unknown) =>
    defaults.some((param) => param.name === name && param.default === value);
  return Object.fromEntries(
    Object.entries(asked).filter(([name, value]) => !isDefault(name, value)),
  );
}

/** Says which values of the request the saved matrix replaced. Null when it replaced none. */
export function replacedNote(asked: Record<string, unknown>, matrix: ParamMatrix): string | null {
  const replaced = Object.entries(matrix).filter(([name]) => Object.hasOwn(asked, name));
  if (replaced.length === 0) return null;
  const words = replaced.map(
    ([name, values]) =>
      `${name}=${asked[name]} is a default, so the run uses the matrix of the eval (${values.join(", ")}) for ${name}.`,
  );
  return `${words.join(" ")} To run only the default, send "matrix": {} with the request, or turn the matrix off in "New run".`;
}
