import {
  createHash,
  createPublicKey,
  constants as cryptoConstants,
  type JsonWebKey,
  randomBytes,
  timingSafeEqual,
  verify,
} from "node:crypto";
import type { Config } from "@/config";
import { DEMO_VISITOR_EXTERNAL_ID } from "./demo-state";
import { newToken } from "./password";
import { safeNext } from "./routes";
import {
  type Account,
  type AccountsDb,
  countAccounts,
  createAccount,
  findAccountByEmail,
  normalizeEmail,
} from "./store";

/**
 * Sign-in to the open-source console with an OpenID Connect provider (ADR-0027): the
 * authorization code flow with PKCE, state and nonce, a confidential client, and the ID token's
 * signature checked against the provider's published keys. Who may sign in is the allowed email
 * domains and addresses; a new allowed person joins as a member, and the first admin is never
 * made here.
 */

export type OidcSettings = {
  issuer: string;
  clientId: string;
  clientSecret: string;
  /** Email domains whose people may sign in, lower case, without `@`. */
  allowedDomains: readonly string[];
  /** Single addresses that may sign in, lower case. */
  allowedEmails: readonly string[];
};

/** The OIDC settings when sign-in with a provider is on (`config.ts` checks they are complete). */
export function oidcSettings(config: Pick<Config, "login">): OidcSettings | null {
  const { issuer, clientId, clientSecret, allowedDomains, allowedEmails } = config.login.oidc;
  if (!issuer || !clientId || !clientSecret) return null;
  return {
    issuer,
    clientId,
    clientSecret,
    allowedDomains: allowedDomains ?? [],
    allowedEmails: allowedEmails ?? [],
  };
}

/** Where the provider sends the browser back: registered at the provider as the redirect URL. */
export function oidcRedirectUri(config: Pick<Config, "app">): string {
  return `${(config.app.publicUrl || config.app.baseUrl).replace(/\/+$/, "")}/login/oidc/callback`;
}

export type OidcDeps = { fetch: typeof globalThis.fetch; now: () => number };

export const defaultOidcDeps: OidcDeps = { fetch: (...args) => fetch(...args), now: Date.now };

export type OidcIdentity = { subject: string; email: string; name: string };

/** The browser's half of a sign-in in progress: state, nonce, PKCE verifier and the next page. */
export const OIDC_COOKIE = "ratel_oidc";
/** How long a sign-in may wait at the provider. */
export const OIDC_COOKIE_TTL_MS = 10 * 60 * 1000;

const FETCH_TIMEOUT_MS = 10_000;
/** Clock difference tolerated between this server and the provider. */
const SKEW_MS = 60_000;

type Pending = { state: string; nonce: string; verifier: string; next: string; at: number };

type Discovery = {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  jwksUri: string;
};

/** Why a sign-in was refused: the sign-in page shows the words for it (never text from a URL). */
export type OidcRefusalReason = "failed" | "not_allowed" | "no_admin";

export type OidcRefusal = { ok: false; reason: OidcRefusalReason; message: string };

const refused = (message: string, reason: OidcRefusalReason = "failed"): OidcRefusal => ({
  ok: false,
  reason,
  message,
});

const trimSlash = (url: string) => url.replace(/\/+$/, "");

function endpoint(value: unknown): string | null {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const { protocol } = new URL(value);
  return protocol === "https:" || protocol === "http:" ? value : null;
}

async function getJson(deps: OidcDeps, url: string, init?: RequestInit): Promise<unknown> {
  const response = await deps.fetch(url, {
    ...init,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

async function discover(settings: OidcSettings, deps: OidcDeps): Promise<Discovery> {
  const issuer = trimSlash(settings.issuer);
  const doc = (await getJson(deps, `${issuer}/.well-known/openid-configuration`)) as Record<
    string,
    unknown
  >;
  // The provider names itself; a document for another issuer is not this provider's.
  if (typeof doc.issuer !== "string" || trimSlash(doc.issuer) !== issuer) {
    throw new Error("the discovery document names another issuer");
  }
  const authorizationEndpoint = endpoint(doc.authorization_endpoint);
  const tokenEndpoint = endpoint(doc.token_endpoint);
  const jwksUri = endpoint(doc.jwks_uri);
  if (!authorizationEndpoint || !tokenEndpoint || !jwksUri) {
    throw new Error("the discovery document lacks an endpoint");
  }
  return { issuer: doc.issuer, authorizationEndpoint, tokenEndpoint, jwksUri };
}

const random = () => randomBytes(32).toString("base64url");

/**
 * Where to send the browser to sign in, and the cookie that keeps this sign-in's state, nonce and
 * PKCE verifier until the provider sends it back.
 */
export async function beginSignIn(
  settings: OidcSettings,
  input: { redirectUri: string; next: string | null | undefined },
  deps: OidcDeps = defaultOidcDeps,
): Promise<{ url: string; cookie: string }> {
  const provider = await discover(settings, deps);
  const pending: Pending = {
    state: random(),
    nonce: random(),
    verifier: random(),
    next: safeNext(input.next),
    at: deps.now(),
  };
  const url = new URL(provider.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", settings.clientId);
  url.searchParams.set("redirect_uri", input.redirectUri);
  url.searchParams.set("scope", "openid email profile");
  url.searchParams.set("state", pending.state);
  url.searchParams.set("nonce", pending.nonce);
  url.searchParams.set(
    "code_challenge",
    createHash("sha256").update(pending.verifier).digest("base64url"),
  );
  url.searchParams.set("code_challenge_method", "S256");
  return {
    url: url.toString(),
    cookie: Buffer.from(JSON.stringify(pending)).toString("base64url"),
  };
}

function readPending(cookie: string | undefined, now: number): Pending | null {
  if (!cookie) return null;
  try {
    const value = JSON.parse(Buffer.from(cookie, "base64url").toString("utf8")) as Pending;
    const strings = [value.state, value.nonce, value.verifier, value.next];
    if (!strings.every((s) => typeof s === "string" && s) || typeof value.at !== "number") {
      return null;
    }
    return now - value.at <= OIDC_COOKIE_TTL_MS ? value : null;
  } catch {
    return null;
  }
}

function sameSecret(a: string, b: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

type Verifier = { hash: string | null; padding?: number; saltLength?: number; ieee?: boolean };

const ALGORITHMS: Record<string, Verifier> = {
  RS256: { hash: "sha256" },
  RS384: { hash: "sha384" },
  RS512: { hash: "sha512" },
  PS256: { hash: "sha256", padding: cryptoConstants.RSA_PKCS1_PSS_PADDING, saltLength: 32 },
  PS384: { hash: "sha384", padding: cryptoConstants.RSA_PKCS1_PSS_PADDING, saltLength: 48 },
  PS512: { hash: "sha512", padding: cryptoConstants.RSA_PKCS1_PSS_PADDING, saltLength: 64 },
  ES256: { hash: "sha256", ieee: true },
  ES384: { hash: "sha384", ieee: true },
  ES512: { hash: "sha512", ieee: true },
  EdDSA: { hash: null },
};

const json = (part: string) =>
  JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;

/** The ID token's claims once its signature checks against one of the provider's keys. */
async function verifiedClaims(
  idToken: string,
  provider: Discovery,
  deps: OidcDeps,
): Promise<Record<string, unknown>> {
  const parts = idToken.split(".");
  if (parts.length !== 3) throw new Error("the ID token is not a JWT");
  const [headerPart, bodyPart, signaturePart] = parts as [string, string, string];
  const header = json(headerPart);
  const algorithm = typeof header.alg === "string" ? ALGORITHMS[header.alg] : undefined;
  // "none" and the HMAC algorithms are not in the list: only the provider's own keys sign.
  if (!algorithm) throw new Error(`the ID token's algorithm ${String(header.alg)} is not accepted`);
  const jwks = (await getJson(deps, provider.jwksUri)) as {
    keys?: (JsonWebKey & { kid?: string; use?: string })[];
  };
  const candidates = (jwks.keys ?? []).filter(
    (key) =>
      (header.kid === undefined || key.kid === header.kid) && (!key.use || key.use === "sig"),
  );
  const data = Buffer.from(`${headerPart}.${bodyPart}`);
  const signature = Buffer.from(signaturePart, "base64url");
  const good = candidates.some((jwk) => {
    try {
      const key = createPublicKey({ key: jwk, format: "jwk" });
      return verify(
        algorithm.hash,
        data,
        {
          key,
          padding: algorithm.padding,
          saltLength: algorithm.saltLength,
          dsaEncoding: algorithm.ieee ? "ieee-p1363" : undefined,
        },
        signature,
      );
    } catch {
      return false;
    }
  });
  if (!good) throw new Error("the ID token's signature does not check");
  return json(bodyPart);
}

/**
 * Finishes a sign-in the provider sent back: checks the state against this browser's cookie,
 * trades the code (with the PKCE verifier) for an ID token, and checks that token. Answers the
 * person's verified email and name, and the page to go to.
 */
export async function completeSignIn(
  settings: OidcSettings,
  input: {
    code: string | null;
    state: string | null;
    cookie: string | undefined;
    redirectUri: string;
  },
  deps: OidcDeps = defaultOidcDeps,
): Promise<{ ok: true; identity: OidcIdentity; next: string } | OidcRefusal> {
  const pending = readPending(input.cookie, deps.now());
  if (!pending) return refused("This sign-in expired or began in another browser. Try again.");
  if (!input.state || !sameSecret(input.state, pending.state)) {
    return refused("This sign-in began in another browser. Try again.");
  }
  if (!input.code) return refused("The identity provider sent no code. Try again.");
  try {
    const provider = await discover(settings, deps);
    const credentials = `${encodeURIComponent(settings.clientId)}:${encodeURIComponent(settings.clientSecret)}`;
    const tokens = (await getJson(deps, provider.tokenEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        Authorization: `Basic ${Buffer.from(credentials).toString("base64")}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: input.code,
        redirect_uri: input.redirectUri,
        code_verifier: pending.verifier,
      }).toString(),
    })) as { id_token?: unknown };
    if (typeof tokens.id_token !== "string") throw new Error("the provider sent no ID token");
    const claims = await verifiedClaims(tokens.id_token, provider, deps);

    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    const now = deps.now();
    const problem =
      trimSlash(String(claims.iss)) !== trimSlash(settings.issuer)
        ? "issuer"
        : !audiences.includes(settings.clientId)
          ? "audience"
          : audiences.length > 1 && claims.azp !== settings.clientId
            ? "authorized party"
            : typeof claims.exp !== "number" || claims.exp * 1000 < now - SKEW_MS
              ? "expiry"
              : typeof claims.nonce !== "string" || !sameSecret(claims.nonce, pending.nonce)
                ? "nonce"
                : typeof claims.sub !== "string" || !claims.sub
                  ? "subject"
                  : null;
    if (problem) throw new Error(`the ID token's ${problem} does not check`);
    if (typeof claims.email !== "string" || !claims.email) {
      return refused("The identity provider sent no email address. Ask it for the email scope.");
    }
    // An unverified address could name someone else's account.
    if (claims.email_verified !== true) {
      return refused("The identity provider has not verified this email address.");
    }
    const email = normalizeEmail(claims.email);
    const name =
      typeof claims.name === "string" && claims.name.trim()
        ? claims.name.trim()
        : (email.split("@")[0] ?? email);
    return {
      ok: true,
      identity: { subject: claims.sub as string, email, name },
      // Checked again: the cookie is the browser's, so its next page is never trusted as written.
      next: safeNext(pending.next),
    };
  } catch (error) {
    // biome-ignore lint/suspicious/noConsole: the reason goes to the operator's log, not the browser
    console.warn(`Login: OIDC sign-in failed: ${error instanceof Error ? error.message : error}`);
    return refused("The sign-in with the identity provider failed. Try again.");
  }
}

/** Whether an address may sign in: its domain is allowed, or the address itself is. */
export function emailAllowed(
  settings: Pick<OidcSettings, "allowedDomains" | "allowedEmails">,
  email: string,
): boolean {
  const address = normalizeEmail(email);
  if (settings.allowedEmails.includes(address)) return true;
  const at = address.lastIndexOf("@");
  return at > 0 && settings.allowedDomains.includes(address.slice(at + 1));
}

/**
 * The account a verified identity signs in as: the one with its email, or a new member when the
 * address is allowed. The install's first admin is made by setup, never here.
 */
export async function signInIdentity(
  db: AccountsDb,
  settings: Pick<OidcSettings, "allowedDomains" | "allowedEmails">,
  identity: OidcIdentity,
): Promise<{ ok: true; account: Account } | OidcRefusal> {
  if (!emailAllowed(settings, identity.email)) {
    return refused(
      `${normalizeEmail(identity.email)} may not sign in to this install. Ask an admin.`,
      "not_allowed",
    );
  }
  const existing = await findAccountByEmail(db, identity.email);
  // The demo visitor signs in only with a demo launch link (`demo.ts`).
  if (existing?.externalId === DEMO_VISITOR_EXTERNAL_ID) {
    return refused(
      `${normalizeEmail(identity.email)} may not sign in to this install.`,
      "not_allowed",
    );
  }
  if (existing) return { ok: true, account: existing };
  if ((await countAccounts(db)) === 0) {
    return refused(
      "This install has no admin yet. Set it up first, with the link in the log.",
      "no_admin",
    );
  }
  try {
    // A random password nobody knows: this person signs in with the provider only.
    const account = await createAccount(db, {
      email: identity.email,
      name: identity.name,
      password: newToken(),
      role: "member",
    });
    return { ok: true, account };
  } catch (error) {
    // Two sign-ins of one new person at once: the other one made the account.
    const made = await findAccountByEmail(db, identity.email);
    if (made && made.externalId !== DEMO_VISITOR_EXTERNAL_ID) return { ok: true, account: made };
    throw error;
  }
}
