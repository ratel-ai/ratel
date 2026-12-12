import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { cleanClickHouseError, redactRqlSecrets, rqlSecrets } from "../clickhouse/access";

/**
 * The cleaner of ClickHouse error texts of RQL: no part of a secret is left, a secret cut off in
 * the text is cut too, and the rest of the text and the code of the error stay. The secrets are
 * made here from a random password: no real one is written.
 */

const PASSWORD = randomBytes(16).toString("hex");
const PROJECT = "11111111-1111-4111-8111-111111111111";
const SECRETS = rqlSecrets(PASSWORD, PROJECT);
const [, KEY_SECRET = "", PROJECT_KEY = ""] = SECRETS;

function holdsAny(text: string): boolean {
  return SECRETS.some((secret) => {
    for (let i = 0; i + 6 <= secret.length; i++) {
      if (text.includes(secret.slice(i, i + 6))) return true;
    }
    return false;
  });
}

test("the row policy of an UNKNOWN_SETTING error loses its secret and keeps its words", () => {
  const text = `Unknown setting 'SQL_rql_project_id': In scope (project_id = getSetting('SQL_rql_project_id')) AND (lower(hex(SHA256(concat('${KEY_SECRET}:', getSetting('SQL_rql_project_id'))))) = getSetting('SQL_rql_project_key')).`;
  const clean = redactRqlSecrets(text, SECRETS);
  assert.equal(holdsAny(clean), false);
  assert.match(clean, /^Unknown setting 'SQL_rql_project_id': In scope/);
  assert.match(clean, /concat\('\[redacted\]/);
});

test("a secret cut off in the text is cut too", () => {
  for (const cut of [6, 9, 20, 40]) {
    const text = `... concat('${KEY_SECRET.slice(0, cut)}`;
    assert.equal(holdsAny(redactRqlSecrets(text, SECRETS)), false, `the first ${cut}`);
  }
  const middle = `key ${PROJECT_KEY.slice(10, 22)} and ${PASSWORD.slice(3, 12)} end`;
  const clean = redactRqlSecrets(middle, SECRETS);
  assert.equal(holdsAny(clean), false);
  assert.match(clean, /^key \[redacted\] and \[redacted\] end$/);
});

test("a text with no secret stays as it is", () => {
  const text = "Unknown expression identifier `nope` in scope SELECT nope FROM rql.traces.";
  assert.equal(redactRqlSecrets(text, SECRETS), text);
});

test("the cleaned error keeps the code and type, drops the message, stack and cause of the original", () => {
  const original = Object.assign(new Error(`Code: 115. concat('${KEY_SECRET}:' ${PROJECT_KEY}`), {
    code: "115",
    type: "UNKNOWN_SETTING",
    cause: new Error(KEY_SECRET),
  });
  const clean = cleanClickHouseError(original, SECRETS) as Error & {
    code?: unknown;
    type?: unknown;
    cause?: unknown;
  };
  assert.equal(clean.code, "115");
  assert.equal(clean.type, "UNKNOWN_SETTING");
  assert.equal(clean.cause, undefined);
  assert.match(clean.message, /^Code: 115\./);
  assert.equal(holdsAny(`${clean.message}\n${clean.stack}\n${JSON.stringify(clean)}`), false);
});
