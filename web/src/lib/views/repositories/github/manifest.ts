import { z } from "zod";

/**
 * GitHub's manifest flow (https://docs.github.com/apps/sharing-github-apps/registering-a-github-app-from-a-manifest):
 * the console posts a manifest to GitHub, the admin confirms the App on GitHub, GitHub sends them
 * back to `redirect_url` with a one-time `code`, and Ratel trades the code for the App's id, key
 * and secrets. Pure, but for the one `fetch` of the trade.
 */

/** The repository permissions the App asks for: the table of `docs/github-repositories.md`. */
export const GITHUB_APP_PERMISSIONS = {
  metadata: "read",
  contents: "write",
  pull_requests: "write",
  workflows: "write",
  secrets: "write",
  deployments: "read",
  actions: "read",
  checks: "read",
} as const;

/**
 * The events the App subscribes to. GitHub always sends `installation` and
 * `installation_repositories` to an App, so they are not listed.
 */
export const GITHUB_APP_EVENTS = [
  "push",
  "pull_request",
  "pull_request_review",
  "release",
  "deployment",
  "deployment_status",
  "workflow_run",
  "check_suite",
  "repository",
] as const;

/** The paths of this install that GitHub calls. */
export const GITHUB_WEBHOOK_PATH = "/api/v1/github/webhook";
export const GITHUB_SETUP_PATH = "/api/github/setup";
export const GITHUB_MANIFEST_PATH = "/api/github/app-manifest";

/** GitHub refuses an App name over 34 characters. */
const NAME_MAX = 34;

export type GitHubAppManifest = {
  name: string;
  url: string;
  description: string;
  hook_attributes: { url: string; active: boolean };
  redirect_url: string;
  callback_urls: string[];
  setup_url: string;
  setup_on_update: boolean;
  request_oauth_on_install: boolean;
  public: boolean;
  default_permissions: typeof GITHUB_APP_PERMISSIONS;
  default_events: string[];
};

/**
 * The manifest for this install. `baseUrl` is its public origin. GitHub does not deliver
 * webhooks to a local address, so there the webhook starts off: turn it on in the App's settings
 * once a tunnel gives the install a public address.
 */
export function buildGitHubAppManifest(baseUrl: string): GitHubAppManifest {
  const base = baseUrl.replace(/\/+$/, "");
  const setupUrl = `${base}${GITHUB_SETUP_PATH}`;
  return {
    name: appName(base),
    url: base,
    description: "Links this Ratel install to your repositories: code agents, builds and checks.",
    hook_attributes: { url: `${base}${GITHUB_WEBHOOK_PATH}`, active: !isLocalAddress(base) },
    redirect_url: `${base}${GITHUB_MANIFEST_PATH}`,
    callback_urls: [setupUrl],
    setup_url: setupUrl,
    // GitHub sends the person back after `Configure` of an installation that exists too.
    setup_on_update: true,
    request_oauth_on_install: true,
    public: false,
    default_permissions: GITHUB_APP_PERMISSIONS,
    default_events: [...GITHUB_APP_EVENTS],
  };
}

/**
 * Where the browser posts the manifest: the person's own account, or an organization they
 * administer. Null for an organization name GitHub would not accept.
 */
export function manifestFormAction(
  state: string,
  organization?: string | null,
  githubUrl = "https://github.com",
): string | null {
  const org = organization?.trim() ?? "";
  if (org && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(org)) return null;
  const path = org
    ? `/organizations/${encodeURIComponent(org)}/settings/apps/new`
    : "/settings/apps/new";
  return `${githubUrl}${path}?${new URLSearchParams({ state })}`;
}

/** What GitHub returns for a manifest code. Only what Ratel keeps. */
const conversionSchema = z.object({
  id: z.number().int().positive(),
  slug: z.string().min(1),
  client_id: z.string().min(1),
  client_secret: z.string().min(1),
  webhook_secret: z.string().min(1),
  pem: z.string().includes("PRIVATE KEY"),
  html_url: z.url(),
  owner: z.object({ login: z.string().min(1) }),
});

export type CreatedGitHubApp = {
  appId: string;
  slug: string;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  privateKey: string;
  htmlUrl: string;
  owner: string;
};

export type ConversionResult =
  | { ok: true; app: CreatedGitHubApp }
  | { ok: false; reason: "bad_code" | "refused" | "bad_response" };

/** A manifest code: GitHub's are short hex; anything else never reaches the URL. */
const CODE = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * Trades the one-time `code` for the App's credentials (`POST /app-manifests/{code}/conversions`,
 * no authentication: the code is the proof). A failure never holds the code or a secret.
 */
export async function convertManifestCode(
  code: string | null | undefined,
  fetchFn: typeof fetch = fetch,
  apiUrl = "https://api.github.com",
): Promise<ConversionResult> {
  if (!code || !CODE.test(code)) return { ok: false, reason: "bad_code" };
  let response: Response;
  try {
    response = await fetchFn(`${apiUrl}/app-manifests/${code}/conversions`, {
      method: "POST",
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
      },
    });
  } catch {
    return { ok: false, reason: "refused" };
  }
  if (!response.ok) return { ok: false, reason: "refused" };
  const parsed = conversionSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) return { ok: false, reason: "bad_response" };
  const body = parsed.data;
  return {
    ok: true,
    app: {
      appId: String(body.id),
      slug: body.slug,
      clientId: body.client_id,
      clientSecret: body.client_secret,
      webhookSecret: body.webhook_secret,
      privateKey: body.pem,
      htmlUrl: body.html_url,
      owner: body.owner.login,
    },
  };
}

function appName(base: string): string {
  const host = new URL(base).host;
  return `Ratel ${host}`.slice(0, NAME_MAX);
}

function isLocalAddress(base: string): boolean {
  const host = new URL(base).hostname;
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host === "[::1]" ||
    host === "0.0.0.0"
  );
}
