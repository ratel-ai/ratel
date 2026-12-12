import { type Config, getConfig } from "@/config";
import { isLocalEnvironment } from "@/lib/platform/environment";
import { normalizeOrganizationSettings, slugify } from "@/lib/platform/organization";

type DeploymentConfig = Pick<Config, "app" | "database" | "traceSignals">;

const isOss = (config: DeploymentConfig) => config.app.composition === "oss";

const LOCAL_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** The compose default, and public: `.env.example` and `docker-compose.yml` both carry it. */
const DEFAULT_DATABASE_PASSWORD = "ratel";

/** `app.organizationName` (RATEL_ORG_NAME), or null when unset. Throws on a name the settings form would refuse. */
export function configuredOrganizationName(config: DeploymentConfig = getConfig()): string | null {
  if (!isOss(config)) return null;
  const name = config.app.organizationName;
  if (!name) return null;
  const normalized = normalizeOrganizationSettings({ name, slug: slugify(name) || "org" });
  if (!normalized.ok) throw new Error(`RATEL_ORG_NAME: ${normalized.error}`);
  return normalized.name;
}

function isPublicUrl(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return !LOCAL_HOSTS.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

function databasePassword(url: string | undefined): string | null {
  try {
    return url ? decodeURIComponent(new URL(url).password) : null;
  } catch {
    return null;
  }
}

/** The secrets an open-source deployment left at their public defaults. Names, never values. */
function publicDefaults(config: DeploymentConfig): string[] {
  const found: string[] = [];
  if (databasePassword(config.database.url) === DEFAULT_DATABASE_PASSWORD) {
    found.push("POSTGRES_PASSWORD is the public default; recreate the database with your own");
  }
  if (!config.traceSignals.hashSalt) {
    found.push("TRACE_SIGNALS_HASH_SALT is not set; hashes would use the public development salt");
  }
  return found;
}

/**
 * What the open-source edition does at boot about public default secrets (D10):
 * - `refuse`: a deployed environment (APP_ENV not development, local or test; the image sets
 *   production) has one, whatever BASE_URL is. The process exits and names each setting.
 * - `banner`: the same, with RATEL_INSECURE_DEFAULTS=1, the operator's choice to run on them.
 * - `warn`: a local environment with a public BASE_URL has one.
 * - `none`: nothing to say, or the Cloud composition.
 */
export function defaultSecretsCheck(config: DeploymentConfig = getConfig()): {
  action: "none" | "warn" | "banner" | "refuse";
  issues: string[];
} {
  if (!isOss(config)) return { action: "none", issues: [] };
  const issues = publicDefaults(config);
  if (issues.length === 0) return { action: "none", issues };
  if (isLocalEnvironment(config.app.environment)) {
    return isPublicUrl(config.app.baseUrl)
      ? { action: "warn", issues }
      : { action: "none", issues: [] };
  }
  return { action: config.app.insecureDefaults ? "banner" : "refuse", issues };
}

/**
 * A warning for a deployed open-source install whose public origin is a local address. The image
 * runs as production, so MCP clients and the links the app prints use BASE_URL (or
 * APP_PUBLIC_URL), not the address a request came on. Null when there is nothing to say.
 */
export function publicOriginWarning(config: DeploymentConfig = getConfig()): string | null {
  if (!isOss(config) || isLocalEnvironment(config.app.environment)) return null;
  const origin = config.app.publicUrl || config.app.baseUrl;
  if (isPublicUrl(origin)) return null;
  return `[deployment] BASE_URL is ${origin || "unset"}: MCP clients and the links this app prints point there. Set BASE_URL to the address people open, e.g. https://ratel.example.com.`;
}

/** The log lines of {@link defaultSecretsCheck}'s result; empty for `none`. */
export function defaultSecretsMessage(check: ReturnType<typeof defaultSecretsCheck>): string[] {
  const listed = check.issues.map((issue) => `[deployment]   - ${issue}`);
  switch (check.action) {
    case "none":
      return [];
    case "warn":
      return check.issues.map((issue) => `[deployment] ${issue}`);
    case "refuse":
      return [
        "[deployment] Refusing to start on public default secrets:",
        ...listed,
        "[deployment] Set each one (openssl rand -hex 32), or RATEL_INSECURE_DEFAULTS=1 to run on them anyway.",
      ];
    case "banner":
      return [
        "[deployment] ************************************************************************",
        "[deployment] RATEL_INSECURE_DEFAULTS=1: running on public default secrets. Anyone who",
        "[deployment] reads this repository knows them. Never expose this install.",
        ...listed,
        "[deployment] ************************************************************************",
      ];
  }
}
