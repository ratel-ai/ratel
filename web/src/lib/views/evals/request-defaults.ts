import type { SandboxVersionSummary } from "@/lib/views/sandboxes";
import { newestByName } from "@/lib/views/sandboxes/domain/by-name";
import type { ParamMatrix } from "./domain/eval";
import type { SandboxPort } from "./experiments";

/**
 * The exception for the requests that the Ratel CLI can send, on the two key routes that start runs.
 * The CLI sends each default of its `ratel.yaml` as a param, so its request does not show which
 * params a person named. It always names a version id, or `latest` with the sandbox of its
 * `ratel.yaml`. For such a request, a value that is a default of that version does not count as
 * named. On each other request, each param counts as named.
 *
 * Remove this module when a request can say which params a person named, and the CLI versions from
 * before that are not in use.
 */

/** The declared params whose default values do not count as named. */
export type RequestDefaults = SandboxVersionSummary["params"];

const LATEST_OF = 100;

/**
 * The declared params of the version that the request names. An eval can run on another one, whose
 * defaults the CLI does not send. Undefined for a request that the CLI does not send.
 */
export async function defaultsOfRequest(
  projectId: string,
  { sandboxVersion, sandbox }: { sandboxVersion?: string; sandbox?: string },
  sandboxes: Pick<SandboxPort, "getVersion" | "listVersions">,
): Promise<RequestDefaults | undefined> {
  if (sandboxVersion === undefined) return undefined;
  if (sandboxVersion !== "latest") {
    return (await sandboxes.getVersion(projectId, sandboxVersion))?.params ?? [];
  }
  if (sandbox === undefined) return undefined;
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

/**
 * What the run does with each value of the request whose param is in the saved matrix of the eval.
 * Null when there is none.
 */
export function matrixNote(
  asked: Record<string, unknown>,
  named: Record<string, unknown>,
  saved: ParamMatrix,
): string | null {
  const both = Object.entries(saved).filter(([name]) => Object.hasOwn(asked, name));
  const used = both.filter(([name]) => Object.hasOwn(named, name));
  const left = both.filter(([name]) => !Object.hasOwn(named, name));
  const words = [
    ...used.map(
      ([name, values]) =>
        `${name}=${asked[name]} is not a default of the version that the request names, so the run uses only this value, and not the matrix of the eval (${values.join(", ")}), for ${name}.`,
    ),
    ...(used.length > 0
      ? ["If you did not choose it, your ratel.yaml has another default than that version."]
      : []),
    ...left.map(
      ([name, values]) =>
        `${name}=${asked[name]} is a default, so the run uses the matrix of the eval (${values.join(", ")}) for ${name}.`,
    ),
    ...(left.length > 0
      ? [
          'To run only the default, send "matrix": {} with the request, or turn the matrix off in "New run".',
        ]
      : []),
  ];
  return words.length > 0 ? words.join(" ") : null;
}
