/**
 * The commit of a version: a trace that sends `service.version` (and no `vcs.ref.head.revision`)
 * gets the commit of the linked repository's tag for that version. GitHub releases are tags, so
 * the tags cover them. Pure: the tags come from the GitHub port, through {@link cachedTags}.
 *
 * The tag-name variants and their confidence (the best rank wins; two commits at it, no match):
 * - `v1.2.3`, `1.2.3`, `app@1.2.3` / `app-v1.2.3` / `app/v1.2.3` of the service (name or
 *   namespace) `app`: 0.95
 * - a platform or build suffix, `v1.2.3-mac`, `v1.2.3+linux`: 0.85
 * - the prefix of another name, `app@1.2.3` for the service `web` or for no name: 0.7
 * - both, `app@1.2.3-mac` for the service `web`: 0.6
 * A prerelease suffix (`-rc.1`, `-beta`) is another version, not a match.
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

const CONFIDENCE = {
  own: 0.95,
  ownSuffixed: 0.85,
  other: 0.7,
  otherSuffixed: 0.6,
} as const;

/** The version a value names, lower case and without a leading `v`; null for anything else. */
export function versionOf(value: string): string | null {
  const version = value.trim().toLowerCase().replace(/^v/, "");
  return VERSION.test(version) ? version : null;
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
  const pattern = new RegExp(`^(?:(.+?)[@/-])?v?${escapeRegExp(wanted)}(?:[-_+](.+))?$`);
  const own = services.map((service) => service.trim().toLowerCase()).filter(Boolean);
  const ranked = tags.flatMap((tag) => {
    const confidence = confidenceOf(pattern.exec(tag.name.trim().toLowerCase()), own);
    return confidence === null ? [] : [{ sha: tag.sha, tag: tag.name, confidence }];
  });
  if (ranked.length === 0) return null;
  const best = Math.max(...ranked.map((match) => match.confidence));
  const top = ranked.filter((match) => match.confidence === best);
  return new Set(top.map((match) => match.sha)).size === 1 ? top[0] : null;
}

function confidenceOf(match: RegExpExecArray | null, services: readonly string[]): number | null {
  if (!match) return null;
  const [, prefix, suffix] = match;
  if (suffix && PRERELEASE.test(suffix)) return null;
  const own =
    !prefix || services.some((service) => prefix === service || prefix.endsWith(`/${service}`));
  if (own) return suffix ? CONFIDENCE.ownSuffixed : CONFIDENCE.own;
  return suffix ? CONFIDENCE.otherSuffixed : CONFIDENCE.other;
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
