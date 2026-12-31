import type { VersionOrigin } from "./origin";
import type { VersionStatus } from "./version";

/**
 * Which version a run takes when it names a sandbox and no version: the newest ready one of the
 * default branch of its repository, or of a push that says no branch (RTL-847). A version of a pull
 * request or of another branch is `onlyById`: it is code that is not merged, so it runs only in the
 * check of its pull request, or when a run gives its id. It stays so after a merge: the push to the
 * default branch makes its own version. Only a source build differs: a commit is built one time, so
 * a push that moves the default branch to the same commit takes the version over. The store sets `onlyById` (`adapters/only-by-id.ts`). Pure,
 * so a client component can import it.
 */
export type ByNameVersion = { name: string; status: VersionStatus; onlyById?: boolean };

/** Whether a run by name can take the version. */
export function runsByName({ status, onlyById }: Pick<ByNameVersion, "status" | "onlyById">) {
  return status === "ready" && onlyById !== true;
}

/** The version that a run by name takes. `versions` is newest first; null: any sandbox. */
export function newestByName<T extends ByNameVersion>(
  versions: readonly T[],
  sandbox: string | null,
): T | null {
  return (
    versions.find((one) => (sandbox === null || one.name === sandbox) && runsByName(one)) ?? null
  );
}

/** The version ids that a refusal names, at most. */
const MAX_NAMED = 3;

/**
 * Why a run by name starts nothing while the sandbox has ready versions: they are all `onlyById`.
 * Null when it has none of those. `versions` is newest first.
 */
export function onlyByIdRefusal(
  versions: ReadonlyArray<ByNameVersion & { id: string; origin?: VersionOrigin | null }>,
  sandbox: string | null,
): string | null {
  const ready = versions.filter(
    (one) =>
      (sandbox === null || one.name === sandbox) && one.status === "ready" && one.onlyById === true,
  );
  if (ready.length === 0) return null;
  const named = ready.slice(0, MAX_NAMED).map((one) => {
    const { branch = null, pullRequest = null } = one.origin ?? {};
    return `${one.id} (${pullRequest ? `pull request #${pullRequest}` : `branch ${branch}`})`;
  });
  const more = ready.length > named.length ? ` and ${ready.length - named.length} more` : "";
  const what = sandbox === null ? "No sandbox" : `The sandbox ${sandbox}`;
  const has = sandbox === null ? "has a ready version" : "has no ready version";
  return `${what} ${has} of the default branch, and a run by name uses no other code. Push from the default branch, or run one of these versions by its id: ${named.join(", ")}${more}.`;
}
