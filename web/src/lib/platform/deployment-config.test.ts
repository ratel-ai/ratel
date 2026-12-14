import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveConfig } from "@/config";
import {
  defaultSecretsCheck as checkOf,
  defaultSecretsMessage,
  configuredOrganizationName as organizationNameOf,
  publicOriginWarning as originWarningOf,
} from "./deployment-config";

type Env = Record<string, string | undefined>;
const configuredOrganizationName = (env: Env) => organizationNameOf(resolveConfig({ env }));
const check = (env: Env) => checkOf(resolveConfig({ env }));
const originWarning = (env: Env) => originWarningOf(resolveConfig({ env }));

test("the organization name is trimmed, and blank means none", () => {
  assert.equal(configuredOrganizationName({ RATEL_ORG_NAME: "  Acme  " }), "Acme");
  assert.equal(configuredOrganizationName({ RATEL_ORG_NAME: "   " }), null);
  assert.equal(configuredOrganizationName({}), null);
});

test("a name over the limit throws and names the variable", () => {
  assert.throws(
    () => configuredOrganizationName({ RATEL_ORG_NAME: "x".repeat(61) }),
    /^Error: RATEL_ORG_NAME: /,
  );
  assert.equal(configuredOrganizationName({ RATEL_ORG_NAME: "x".repeat(60) }), "x".repeat(60));
});

test("the Cloud composition ignores the organization name", () => {
  assert.equal(
    configuredOrganizationName({ RATEL_COMPOSITION: "cloud", RATEL_ORG_NAME: "Acme" }),
    null,
  );
});

const PUBLIC_URL = "https://ratel.example.com/api/v1";
const DEFAULT_DB = "postgres://ratel:ratel@db:5432/ratel";
const OWN_DB = "postgres://ratel:0123abcd@db:5432/ratel";
const DEPLOYED = { APP_ENV: "production" };

test("a deployed install on the default salt or password refuses to start, whatever BASE_URL is", () => {
  for (const BASE_URL of [
    undefined,
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    PUBLIC_URL,
  ]) {
    const salt = check({ ...DEPLOYED, BASE_URL, DATABASE_URL: OWN_DB });
    assert.equal(salt.action, "refuse", String(BASE_URL));
    assert.equal(salt.issues.length, 1);
    assert.match(salt.issues[0], /TRACE_SIGNALS_HASH_SALT/);

    const password = check({
      ...DEPLOYED,
      BASE_URL,
      DATABASE_URL: DEFAULT_DB,
      TRACE_SIGNALS_HASH_SALT: "s3cret-salt",
    });
    assert.equal(password.action, "refuse");
    assert.match(password.issues.join("\n"), /POSTGRES_PASSWORD/);
    assert.doesNotMatch(password.issues.join("\n"), /s3cret-salt/);
  }
});

test("a missing, blank or placeholder salt counts as the default", () => {
  for (const salt of [undefined, "  ", "REPLACE_ME"]) {
    assert.equal(
      check({ ...DEPLOYED, DATABASE_URL: OWN_DB, TRACE_SIGNALS_HASH_SALT: salt }).action,
      "refuse",
    );
  }
});

test("the refusal names each setting and says how to go on", () => {
  const lines = defaultSecretsMessage(check({ ...DEPLOYED, DATABASE_URL: DEFAULT_DB })).join("\n");
  assert.match(lines, /Refusing to start/);
  assert.match(lines, /TRACE_SIGNALS_HASH_SALT/);
  assert.match(lines, /POSTGRES_PASSWORD/);
  assert.match(lines, /RATEL_INSECURE_DEFAULTS=1/);
});

test("RATEL_INSECURE_DEFAULTS=1 starts on them with a banner", () => {
  const result = check({ ...DEPLOYED, DATABASE_URL: DEFAULT_DB, RATEL_INSECURE_DEFAULTS: "1" });
  assert.equal(result.action, "banner");
  const lines = defaultSecretsMessage(result).join("\n");
  assert.match(lines, /RATEL_INSECURE_DEFAULTS=1: running on public default secrets/);
  assert.match(lines, /TRACE_SIGNALS_HASH_SALT/);
  assert.equal(
    check({ ...DEPLOYED, DATABASE_URL: DEFAULT_DB, RATEL_INSECURE_DEFAULTS: "0" }).action,
    "refuse",
  );
});

test("a deployed install with its own secrets starts quietly", () => {
  const result = check({ ...DEPLOYED, DATABASE_URL: OWN_DB, TRACE_SIGNALS_HASH_SALT: "0123abcd" });
  assert.deepEqual(result, { action: "none", issues: [] });
  assert.deepEqual(defaultSecretsMessage(result), []);
});

test("a local environment only warns, and only with a public BASE_URL", () => {
  assert.equal(check({ DATABASE_URL: DEFAULT_DB }).action, "none");
  assert.equal(check({ DATABASE_URL: DEFAULT_DB, BASE_URL: "http://[::1]:3000" }).action, "none");
  assert.equal(check({ DATABASE_URL: DEFAULT_DB, BASE_URL: "not a url" }).action, "none");
  const warned = check({ DATABASE_URL: DEFAULT_DB, BASE_URL: PUBLIC_URL });
  assert.equal(warned.action, "warn");
  assert.equal(warned.issues.length, 2);
});

test("the Cloud composition is left alone", () => {
  assert.equal(
    check({ ...DEPLOYED, RATEL_COMPOSITION: "cloud", DATABASE_URL: DEFAULT_DB }).action,
    "none",
  );
});

// The image runs as production, where MCP and the links it prints use BASE_URL, not the request.
test("a deployed open-source install with a local BASE_URL is warned, naming the setting", () => {
  const warning = originWarning({ ...DEPLOYED });
  assert.match(warning ?? "", /BASE_URL/);
  assert.match(warning ?? "", /localhost/);
  assert.match(originWarning({ ...DEPLOYED, BASE_URL: "http://127.0.0.1:3000" }) ?? "", /BASE_URL/);
});

test("no origin warning with a public BASE_URL or APP_PUBLIC_URL, locally, or in Cloud", () => {
  assert.equal(originWarning({ ...DEPLOYED, BASE_URL: "https://ratel.example.com" }), null);
  assert.equal(originWarning({ ...DEPLOYED, APP_PUBLIC_URL: "https://ratel.example.com" }), null);
  assert.equal(originWarning({}), null);
  assert.equal(originWarning({ ...DEPLOYED, RATEL_COMPOSITION: "cloud" }), null);
});
