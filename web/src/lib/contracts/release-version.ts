/**
 * The release a trace's `service.version` names, read the same way by every layer: the trace
 * filters (`synthesis`), the release tags of a linked repository and Fixes' release filter
 * (`views`). Pure.
 */

const VERSION = /^\d+(?:\.\d+){1,3}(?:[-+][0-9a-z][0-9a-z.\-+_]*)?$/;

/** The version a value names, lower case and without a leading `v`; null for anything else. */
export function versionOf(value: string): string | null {
  const version = value.trim().toLowerCase().replace(/^v/, "");
  return VERSION.test(version) ? version : null;
}

/** An `x.y.z` (or `x.y.z.w`) inside the build metadata of a version, e.g. `mac.3.12.0` gives `3.12.0`. */
const EMBEDDED = /(?<!\d)(?<!\d\.)(\d+\.\d+\.\d+(?:\.\d+)?)(?!\d|\.\d)/g;

/** The releases inside a version's build metadata (after its first `+`), in order. */
export function embeddedVersions(version: string): string[] {
  const plus = version.indexOf("+");
  if (plus < 0) return [];
  return [...version.slice(plus + 1).matchAll(EMBEDDED)].map((match) => match[1]);
}

/**
 * The release a version names, for the words a person reads: the release inside its build
 * metadata when there is one (`0.6.2+mac.3.12.0` → `3.12.0`), else the version itself; null for
 * a value that names no release.
 */
export function releaseVersionOf(value: string): string | null {
  const version = versionOf(value);
  if (!version) return null;
  return embeddedVersions(version)[0] ?? version.replace(/[-+].*$/, "");
}
