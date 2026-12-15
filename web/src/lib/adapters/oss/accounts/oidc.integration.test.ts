import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { describe, it } from "node:test";
import { drizzle } from "drizzle-orm/pglite";
import { createMigratedPGlite } from "@/lib/platform/db/test-support";
import { DEMO_VISITOR_EMAIL, DEMO_VISITOR_EXTERNAL_ID } from "./demo-state";
import {
  beginSignIn,
  completeSignIn,
  emailAllowed,
  type OidcDeps,
  type OidcSettings,
  signInIdentity,
} from "./oidc";
import {
  type AccountsDb,
  checkPassword,
  createAccount,
  createSession,
  deleteSession,
  sessionAccount,
} from "./store";

const ISSUER = "https://id.example.test";
const REDIRECT = "https://ratel.example.test/login/oidc/callback";
const NOW = Date.UTC(2026, 11, 8, 12);

const SETTINGS: OidcSettings = {
  issuer: ISSUER,
  clientId: "ratel-console",
  clientSecret: "client-secret-for-tests",
  allowedDomains: ["example.com"],
  allowedEmails: ["guest@other.test"],
};

function b64url(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

/** A fake identity provider: discovery, keys, and a token endpoint that checks PKCE. */
function fakeProvider(options: { claims?: Record<string, unknown>; key?: KeyObject } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = { ...publicKey.export({ format: "jwk" }), kid: "k1", alg: "RS256", use: "sig" };
  const state = { challenge: "", nonce: "", tokenRequests: 0, lastAuth: "" };

  function idToken(claims: Record<string, unknown>): string {
    const header = b64url(JSON.stringify({ alg: "RS256", kid: "k1", typ: "JWT" }));
    const body = b64url(JSON.stringify(claims));
    const signature = sign("sha256", Buffer.from(`${header}.${body}`), options.key ?? privateKey);
    return `${header}.${body}.${b64url(signature)}`;
  }

  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === `${ISSUER}/.well-known/openid-configuration`) {
      return Response.json({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
      });
    }
    if (url === `${ISSUER}/jwks`) return Response.json({ keys: [jwk] });
    if (url === `${ISSUER}/token`) {
      state.tokenRequests++;
      state.lastAuth = new Headers(init?.headers).get("authorization") ?? "";
      const form = new URLSearchParams(String(init?.body));
      const verifier = form.get("code_verifier") ?? "";
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      if (form.get("code") !== "good-code" || challenge !== state.challenge)
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      if (form.get("redirect_uri") !== REDIRECT)
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      return Response.json({
        access_token: "at",
        token_type: "Bearer",
        id_token: idToken({
          iss: ISSUER,
          aud: SETTINGS.clientId,
          sub: "user-1",
          email: "ada@example.com",
          email_verified: true,
          name: "Ada Lovelace",
          nonce: state.nonce,
          iat: Math.floor(NOW / 1000),
          exp: Math.floor(NOW / 1000) + 300,
          ...options.claims,
        }),
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof globalThis.fetch;

  const deps: OidcDeps = { fetch, now: () => NOW };

  /** Starts a sign-in and plays the provider's side of the redirect. */
  async function start(next = "/project/p1") {
    const begun = await beginSignIn(SETTINGS, { redirectUri: REDIRECT, next }, deps);
    const authorize = new URL(begun.url);
    state.challenge = authorize.searchParams.get("code_challenge") ?? "";
    state.nonce = authorize.searchParams.get("nonce") ?? "";
    return { ...begun, authorize, returnedState: authorize.searchParams.get("state") ?? "" };
  }

  return { deps, state, start };
}

async function db(): Promise<AccountsDb> {
  return drizzle(await createMigratedPGlite()) as unknown as AccountsDb;
}

async function withAdmin(database: AccountsDb) {
  return createAccount(database, {
    email: "root@example.com",
    name: "Root",
    password: "correct horse battery",
    role: "admin",
  });
}

describe("OIDC sign-in, the protocol", () => {
  it("sends the browser to the provider with state, nonce and an S256 PKCE challenge", async () => {
    const idp = fakeProvider();
    const { authorize, cookie } = await idp.start();
    assert.equal(`${authorize.origin}${authorize.pathname}`, `${ISSUER}/authorize`);
    assert.equal(authorize.searchParams.get("client_id"), "ratel-console");
    assert.equal(authorize.searchParams.get("redirect_uri"), REDIRECT);
    assert.equal(authorize.searchParams.get("response_type"), "code");
    assert.equal(authorize.searchParams.get("scope"), "openid email profile");
    assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
    assert.ok((authorize.searchParams.get("state") ?? "").length >= 32);
    assert.ok((authorize.searchParams.get("nonce") ?? "").length >= 32);
    assert.doesNotMatch(authorize.toString(), /client-secret/);
    assert.doesNotMatch(cookie, /client-secret/);
  });

  it("signs in: the code becomes the verified email and name, and the next page", async () => {
    const idp = fakeProvider();
    const { cookie, returnedState } = await idp.start();
    const result = await completeSignIn(
      SETTINGS,
      { code: "good-code", state: returnedState, cookie, redirectUri: REDIRECT },
      idp.deps,
    );
    assert.deepEqual(result, {
      ok: true,
      identity: { subject: "user-1", email: "ada@example.com", name: "Ada Lovelace" },
      next: "/project/p1",
    });
    const basic = Buffer.from(`ratel-console:${SETTINGS.clientSecret}`).toString("base64");
    assert.equal(idp.state.lastAuth, `Basic ${basic}`);
  });

  it("refuses a state that is not the one this browser started with", async () => {
    const idp = fakeProvider();
    const { cookie } = await idp.start();
    const result = await completeSignIn(
      SETTINGS,
      { code: "good-code", state: "someone-elses-state", cookie, redirectUri: REDIRECT },
      idp.deps,
    );
    assert.equal(result.ok, false);
    assert.equal(idp.state.tokenRequests, 0);
  });

  it("refuses without the browser's cookie", async () => {
    const idp = fakeProvider();
    const { returnedState } = await idp.start();
    const result = await completeSignIn(
      SETTINGS,
      { code: "good-code", state: returnedState, cookie: undefined, redirectUri: REDIRECT },
      idp.deps,
    );
    assert.equal(result.ok, false);
  });

  const refusals: [string, Record<string, unknown>][] = [
    ["another issuer", { iss: "https://evil.example.test" }],
    ["another audience", { aud: "someone-else" }],
    ["an expired token", { exp: Math.floor(NOW / 1000) - 600 }],
    ["a replayed nonce", { nonce: "old-nonce" }],
    ["an unverified email", { email_verified: false }],
    ["no email", { email: undefined }],
  ];
  for (const [what, claims] of refusals) {
    it(`refuses an ID token with ${what}`, async () => {
      const idp = fakeProvider({ claims });
      const { cookie, returnedState } = await idp.start();
      const result = await completeSignIn(
        SETTINGS,
        { code: "good-code", state: returnedState, cookie, redirectUri: REDIRECT },
        idp.deps,
      );
      assert.equal(result.ok, false, what);
    });
  }

  it("refuses an ID token signed by another key", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const idp = fakeProvider({ key: privateKey });
    const { cookie, returnedState } = await idp.start();
    const result = await completeSignIn(
      SETTINGS,
      { code: "good-code", state: returnedState, cookie, redirectUri: REDIRECT },
      idp.deps,
    );
    assert.equal(result.ok, false);
  });

  it("refuses a code the provider does not take", async () => {
    const idp = fakeProvider();
    const { cookie, returnedState } = await idp.start();
    const result = await completeSignIn(
      SETTINGS,
      { code: "bad-code", state: returnedState, cookie, redirectUri: REDIRECT },
      idp.deps,
    );
    assert.equal(result.ok, false);
  });

  it("keeps the next page on this site", async () => {
    const idp = fakeProvider();
    const { cookie, returnedState } = await idp.start("https://evil.example");
    const result = await completeSignIn(
      SETTINGS,
      { code: "good-code", state: returnedState, cookie, redirectUri: REDIRECT },
      idp.deps,
    );
    assert.ok(result.ok);
    assert.equal(result.next, "/");
  });

  it("keeps the next page on this site when the cookie names another origin", async () => {
    const idp = fakeProvider();
    const { cookie, returnedState } = await idp.start();
    const pending = JSON.parse(Buffer.from(cookie, "base64url").toString("utf8"));
    const forged = Buffer.from(JSON.stringify({ ...pending, next: "//evil.example" })).toString(
      "base64url",
    );
    const result = await completeSignIn(
      SETTINGS,
      { code: "good-code", state: returnedState, cookie: forged, redirectUri: REDIRECT },
      idp.deps,
    );
    assert.ok(result.ok);
    assert.equal(result.next, "/");
  });
});

describe("OIDC sign-in, who gets in", () => {
  it("lets in an allowed domain or an allowed address, any case", () => {
    assert.equal(emailAllowed(SETTINGS, "ada@example.com"), true);
    assert.equal(emailAllowed(SETTINGS, "Ada@EXAMPLE.com"), true);
    assert.equal(emailAllowed(SETTINGS, "guest@other.test"), true);
    assert.equal(emailAllowed(SETTINGS, "eve@other.test"), false);
    assert.equal(emailAllowed(SETTINGS, "eve@sub.example.com"), false);
    assert.equal(emailAllowed(SETTINGS, "eve@example.com.evil.test"), false);
  });

  it("a new allowed person joins as a member and gets a session; sign-out ends it", async () => {
    const database = await db();
    await withAdmin(database);
    const result = await signInIdentity(database, SETTINGS, {
      subject: "user-1",
      email: "Ada@Example.com",
      name: "Ada Lovelace",
    });
    assert.ok(result.ok);
    assert.equal(result.account.email, "ada@example.com");
    assert.equal(result.account.role, "member");
    assert.equal(result.account.name, "Ada Lovelace");

    const { token } = await createSession(database, result.account.id);
    assert.equal((await sessionAccount(database, token))?.id, result.account.id);
    await deleteSession(database, token);
    assert.equal(await sessionAccount(database, token), null);
  });

  it("an existing account signs in as itself, with its own role", async () => {
    const database = await db();
    const admin = await withAdmin(database);
    const result = await signInIdentity(database, SETTINGS, {
      subject: "user-9",
      email: "root@example.com",
      name: "Someone",
    });
    assert.ok(result.ok);
    assert.equal(result.account.id, admin.id);
    assert.equal(result.account.role, "admin");
  });

  it("refuses a person outside the allowed users, and makes no account", async () => {
    const database = await db();
    await withAdmin(database);
    const result = await signInIdentity(database, SETTINGS, {
      subject: "user-2",
      email: "eve@other.test",
      name: "Eve",
    });
    assert.equal(result.ok, false);
    assert.equal(await checkPassword(database, "eve@other.test", ""), null);
  });

  it("never signs in as the demo visitor, even when a provider vouches for its address", async () => {
    const database = await db();
    await withAdmin(database);
    await createAccount(database, {
      email: DEMO_VISITOR_EMAIL,
      name: "Demo visitor",
      password: "correct horse battery",
      role: "member",
      externalId: DEMO_VISITOR_EXTERNAL_ID,
    });
    const result = await signInIdentity(
      database,
      { ...SETTINGS, allowedEmails: [DEMO_VISITOR_EMAIL] },
      { subject: "user-7", email: DEMO_VISITOR_EMAIL, name: "Demo" },
    );
    assert.equal(result.ok, false);
  });

  it("never makes the first admin: an install without an account asks for setup first", async () => {
    const database = await db();
    const result = await signInIdentity(database, SETTINGS, {
      subject: "user-1",
      email: "ada@example.com",
      name: "Ada",
    });
    assert.equal(result.ok, false);
  });
});
