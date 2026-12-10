import { getConfig } from "@/config";
import { getDb, isDbConfigured } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { secretBoxConfigured } from "@/lib/platform/secret-box";
import { readStoredGitHubApp } from "./credentials-store";
import type { CreatedGitHubApp } from "./manifest";

/**
 * The GitHub App of this install: the `GITHUB_*` variables, else the App an admin created from the
 * console (`github_app_credentials`). Each variable that is set wins over its stored value, so a
 * deployment that sets them all never reads the row.
 */
export type GitHubAppSettings = {
  appId?: string;
  appSlug?: string;
  privateKey?: string;
  clientId?: string;
  clientSecret?: string;
  webhookSecret?: string;
  /** Where the App's id and key come from: `none` until both are known. */
  source: "env" | "stored" | "none";
};

type EnvSettings = Omit<GitHubAppSettings, "source">;
type Stored = Pick<
  CreatedGitHubApp,
  "appId" | "slug" | "privateKey" | "clientId" | "clientSecret" | "webhookSecret"
>;

/** Pure: each env value that is set, else the stored one. */
export function mergeGitHubAppSettings(env: EnvSettings, stored: Stored | null): GitHubAppSettings {
  const merged = {
    appId: env.appId || stored?.appId,
    appSlug: env.appSlug || stored?.slug,
    privateKey: env.privateKey || stored?.privateKey,
    clientId: env.clientId || stored?.clientId,
    clientSecret: env.clientSecret || stored?.clientSecret,
    webhookSecret: env.webhookSecret || stored?.webhookSecret,
  };
  const source =
    env.appId && env.privateKey ? "env" : merged.appId && merged.privateKey ? "stored" : "none";
  return { ...merged, source };
}

/** The stored row is read again at most this often per process. */
const STORED_TTL_MS = 60_000;
const logger = getLogger("repositories/github-app");

let cache: { stored: Stored | null; loadedAt: number } | null = null;
let loading: Promise<void> | null = null;

/**
 * The settings now, from the env and the last read of the row. When that read is old, it starts a
 * new one and does not wait for it: an entry point that must see a just-created App awaits
 * {@link loadGitHubAppSettings} first.
 */
export function githubAppSettings(): GitHubAppSettings {
  if (isStale()) void refresh();
  return mergeGitHubAppSettings(getConfig().github, cache?.stored ?? null);
}

/** The settings after reading the row when the last read is old (or `force`). */
export async function loadGitHubAppSettings(
  options: { force?: boolean } = {},
): Promise<GitHubAppSettings> {
  if (options.force || isStale()) await refresh();
  return mergeGitHubAppSettings(getConfig().github, cache?.stored ?? null);
}

/** After a save: this process uses the new App at once. */
export function rememberStoredGitHubApp(app: Stored): void {
  cache = { stored: app, loadedAt: Date.now() };
}

/** Tests only. */
export function resetGitHubAppSettingsForTests(stored: Stored | null = null): void {
  cache = stored ? { stored, loadedAt: Date.now() } : null;
  loading = null;
}

function isStale(): boolean {
  return cache === null || Date.now() - cache.loadedAt > STORED_TTL_MS;
}

function refresh(): Promise<void> {
  loading ??= readRow()
    .then((stored) => {
      cache = { stored, loadedAt: Date.now() };
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** The stored App, or null without a database, a key, a row, or when the row does not open. */
async function readRow(): Promise<Stored | null> {
  const env = getConfig().github;
  // Every value set in the env: the row would change nothing.
  if (
    env.appId &&
    env.appSlug &&
    env.privateKey &&
    env.clientId &&
    env.clientSecret &&
    env.webhookSecret
  ) {
    return null;
  }
  if (!isDbConfigured() || !secretBoxConfigured()) return null;
  try {
    const row = await readStoredGitHubApp(getDb());
    return row
      ? {
          appId: row.appId,
          slug: row.slug,
          privateKey: row.privateKey,
          clientId: row.clientId,
          clientSecret: row.clientSecret,
          webhookSecret: row.webhookSecret,
        }
      : null;
  } catch (error) {
    // Another RATEL_SECRET_KEY, or the database is down: the App counts as not set up.
    logger.warn(
      { error: error instanceof Error ? error.name : "unknown" },
      "github_app_credentials_unreadable",
    );
    return cache?.stored ?? null;
  }
}
