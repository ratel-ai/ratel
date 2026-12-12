/**
 * The commit of a version: a trace that sends `service.version` (and no `vcs.ref.head.revision`)
 * gets the commit of the linked repository's tag for that version. GitHub releases are tags, so
 * the tags cover them. Pure: the tags come from the GitHub port, through {@link cachedTags}.
 *
 * The tag-name variants, best rank first, with their confidence (two commits at the best rank: no
 * match). The prefixes and suffixes follow the RAT-2202 research on what customers tag.
 * 1. `v1.2.3`, `1.2.3`, `app@1.2.3` / `@scope/app@1.2.3` / `app-v1.2.3` / `app/v1.2.3` of the
 *    service (name or namespace) `app`: 0.95
 * 2. a platform suffix, `v1.2.3-mac`, `-win`, `-linux`, `-darwin-arm64`: 0.95 (a desktop app
 *    tags each platform build; an exact tag still wins)
 * 3. another suffix, `v1.2.3-hotfix`: 0.85
 * 4. the prefix of another name, `app@1.2.3` for the service `web` or for no name: 0.7
 * 5. both, `app@1.2.3-mac` for the service `web`: 0.6
 * A prerelease suffix (`-rc.1`, `-beta`) is another version, not a match.
 *
 * When no tag names the whole version, a release inside its build metadata is tried
 * (RAT-2219): `0.6.2+mac.3.12.0` (a package version, then the app release for mac) is `3.12.0`,
 * which `v3.12.0-mac` names. Such a match counts {@link EMBEDDED_PENALTY} less.
 */

import type { RepositoryTag } from "../github/port";

export type { RepositoryTag };

export type ReleaseTagMatch = { sha: string; tag: string; confidence: number };

/**
 * A `service.version` that names a release or a commit, as a Postgres regular expression (case
 * insensitive, on the trimmed value): what {@link versionOf} reads, or 7 to 40 hex characters.
 * A trace with one never gets a time-based guess (shape D of RAT-2202).
 */
export const USABLE_VERSION_SQL =
  "^v?[0-9]+(\\.[0-9]+){1,3}([-+][0-9a-z][0-9a-z.+_-]*)?$|^[0-9a-f]{7,40}$";

const VERSION = /^\d+(?:\.\d+){1,3}(?:[-+][0-9a-z][0-9a-z.\-+_]*)?$/;
const PRERELEASE =
  /^(?:alpha|beta|rc|pre|preview|dev|canary|next|nightly|snapshot)(?:$|[.\-_]?\d)|^\d/;

/** A suffix that names the platform of a build: the same release, built for one platform. */
const PLATFORM =
  /^(?:(?:mac|macos|osx|darwin|win|win32|win64|windows|linux|ubuntu|debian|android|ios)(?:$|[-_.]))|^(?:x64|x86|amd64|arm64|aarch64|universal)$/;

/** Each rank's confidence, best rank first (the order of the comment above). */
const RANKS = [0.95, 0.95, 0.85, 0.7, 0.6] as const;

/** The version a value names, lower case and without a leading `v`; null for anything else. */
export function versionOf(value: string): string | null {
  const version = value.trim().toLowerCase().replace(/^v/, "");
  return VERSION.test(version) ? version : null;
}

/** How much less a release found inside the build metadata counts than the whole version. */
const EMBEDDED_PENALTY = 0.05;

/** An `x.y.z` (or `x.y.z.w`) inside the build metadata of a version, e.g. `mac.3.12.0` gives `3.12.0`. */
const EMBEDDED = /(?<!\d)(?<!\d\.)(\d+\.\d+\.\d+(?:\.\d+)?)(?!\d|\.\d)/g;

/** The releases inside a version's build metadata (after its first `+`), in order. */
function embeddedVersions(version: string): string[] {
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

/** The commit of the tag that names `version`, with its confidence; null when none or two. */
export function matchReleaseTag(
  version: string,
  /** The trace's `service.name` and `service.namespace`: either names its own prefixed tags. */
  services: readonly string[],
  tags: readonly RepositoryTag[],
): ReleaseTagMatch | null {
  const wanted = versionOf(version);
  if (!wanted) return null;
  const whole = matchVersion(wanted, services, tags);
  if (whole) return whole;
  for (const embedded of embeddedVersions(wanted)) {
    const match = matchVersion(embedded, services, tags);
    if (match) {
      return {
        ...match,
        confidence: Math.round((match.confidence - EMBEDDED_PENALTY) * 100) / 100,
      };
    }
  }
  return null;
}

function matchVersion(
  wanted: string,
  services: readonly string[],
  tags: readonly RepositoryTag[],
): ReleaseTagMatch | null {
  const pattern = new RegExp(`^(?:(.+?)[@/-])?v?${escapeRegExp(wanted)}(?:[-_+](.+))?$`);
  const own = services.map((service) => service.trim().toLowerCase()).filter(Boolean);
  const ranked = tags.flatMap((tag) => {
    const rank = rankOf(pattern.exec(tag.name.trim().toLowerCase()), own);
    return rank === null ? [] : [{ sha: tag.sha, tag: tag.name, rank }];
  });
  if (ranked.length === 0) return null;
  const best = Math.min(...ranked.map((match) => match.rank));
  const top = ranked.filter((match) => match.rank === best);
  if (new Set(top.map((match) => match.sha)).size !== 1) return null;
  return { sha: top[0].sha, tag: top[0].tag, confidence: RANKS[best] };
}

/** The tag's place in {@link RANKS}, or null when it does not name the version. */
function rankOf(match: RegExpExecArray | null, services: readonly string[]): number | null {
  if (!match) return null;
  const [, prefix, suffix] = match;
  if (suffix && PRERELEASE.test(suffix)) return null;
  const own =
    !prefix ||
    services.some(
      (service) => prefix === service || prefix.endsWith(`/${service}`) || prefix === `@${service}`,
    );
  if (!own) return suffix ? 4 : 3;
  if (!suffix) return 0;
  return PLATFORM.test(suffix) ? 1 : 2;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export type CachedReadOptions<K, V> = {
  ttlMs: number;
  /** What a failed read gives, until the time to live ends. */
  fallback: V;
  now?: () => number;
  /** What two reads of one key share; the key itself by default. */
  keyOf?: (key: K) => unknown;
  /** Called once per failed read. */
  onError?: (key: K, error: unknown) => void;
};

/**
 * Reads each key (a repository's tags, a commit of it) at most once per `ttlMs`: the drain runs
 * each minute, and a new tag shows up at the next read. A failed read gives `fallback` for as
 * long, so a GitHub outage costs one call per key per `ttlMs`.
 */
export function cachedRead<K, V>(
  read: (key: K) => Promise<V>,
  options: CachedReadOptions<K, V>,
): (key: K) => Promise<V> {
  const now = options.now ?? Date.now;
  const keyOf = options.keyOf ?? ((key: K) => key);
  const cache = new Map<unknown, { at: number; value: V }>();
  return async (key) => {
    const id = keyOf(key);
    const hit = cache.get(id);
    if (hit && now() - hit.at <= options.ttlMs) return hit.value;
    let value = options.fallback;
    try {
      value = await read(key);
    } catch (error) {
      options.onError?.(key, error);
    }
    // A key read once is read again only after `ttlMs`; drop what has expired so the map stays small.
    for (const [old, entry] of cache) if (now() - entry.at > options.ttlMs) cache.delete(old);
    cache.set(id, { at: now(), value });
    return value;
  };
}
