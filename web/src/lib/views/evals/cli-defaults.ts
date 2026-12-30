import { parseClient } from "@/lib/platform/client-version";
import type { SandboxVersionSummary } from "@/lib/views/sandboxes";
import { newestByName } from "@/lib/views/sandboxes/domain/by-name";
import type { ParamMatrix } from "./domain/eval";
import type { SandboxPort } from "./experiments";

/**
 * The one exception for the Ratel CLI in the start of a run. The CLI sends each default of its
 * `ratel.yaml` as a param, so its request does not show which params the person named. For the CLI,
 * a value that is equal to a declared default does not count as named.
 *
 * Remove this module when the CLI sends only the params that a person named and says so in the
 * request, and no version from before that is in use.
 */

/** The declared params with the defaults that a client sends by itself. */
export type SentDefaults = SandboxVersionSummary["params"];

const LATEST_OF = 100;

/**
 * The declared params of the sandbox version that the request of a CLI names: the one of its
 * `ratel.yaml`. An eval can run on another sandbox. Undefined for each other client.
 */
export async function defaultsOfCli(
  request: Request,
  projectId: string,
  { sandboxVersion = "latest", sandbox }: { sandboxVersion?: string; sandbox?: string },
  sandboxes: Pick<SandboxPort, "getVersion" | "listVersions">,
): Promise<SentDefaults | undefined> {
  if (parseClient(request.headers.get("user-agent"))?.name !== "cli") return undefined;
  if (sandboxVersion !== "latest") {
    return (await sandboxes.getVersion(projectId, sandboxVersion))?.params ?? [];
  }
  if (sandbox === undefined) return [];
  const versions = await sandboxes.listVersions(projectId, LATEST_OF);
  return newestByName(versions, sandbox)?.params ?? [];
}

/** The params of a request that a person named: with no default that the client sent by itself. */
export function namedParams(
  asked: Record<string, unknown>,
  defaults: SentDefaults,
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
  return `${words.join(" ")} The CLI sends each default, so Ratel cannot see if you chose it. To run only a default value, turn the matrix off in New run.`;
}
