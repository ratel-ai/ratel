/**
 * The release a `service.version` names. Pure, so every layer can read it: the trace filters
 * (synthesis) show it on a chip, and the repository links (views) match it to a tag
 * (`views/repositories/links/release-tags.ts`).
 *
 * A version is `1.2.3` (or `1.2`, `1.2.3.4`) with an optional leading `v` and an optional
 * `-suffix` or `+build` part. When the build metadata holds a release (RAT-2219), that release is
 * the one a person reads: `0.6.2+mac.3.12.0` (a package version, then the app release for mac)
 * is `3.12.0`.
 */

const VERSION = /^\d+(?:\.\d+){1,3}(?:[-+][0-9a-z][0-9a-z.\-+_]*)?$/;

/** An `x.y.z` (or `x.y.z.w`) inside the build metadata of a version, e.g. `mac.3.12.0` gives `3.12.0`. */
const EMBEDDED = /(?<!\d)(?<!\d\.)(\d+\.\d+\.\d+(?:\.\d+)?)(?!\d|\.\d)/g;

/** The version a value names, lower case and without a leading `v`; null for anything else. */
export function versionOf(value: string): string | null {
  const version = value.trim().toLowerCase().replace(/^v/, "");
  return VERSION.test(version) ? version : null;
}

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
