import assert from "node:assert/strict";
import { test } from "node:test";
import { codeOrWithheld, ERROR_CODE_KEYS, WITHHELD_VALUE } from "../domain/error-code";
import { SAFE_ATTRIBUTE_KEYS } from "../domain/safe-keys";

test("a code reads as it is", () => {
  for (const code of [
    "timeout",
    "500",
    "ECONNRESET",
    "rate_limit-exceeded",
    "java.net.UnknownHostException",
    "Outer$Inner",
    "tokio::time::Elapsed",
    "*errors.errorString",
    "a".repeat(100),
  ])
    assert.equal(codeOrWithheld(code), code);
});

test("any other value is withheld", () => {
  for (const text of [
    "",
    "no order 12",
    "one\ntwo",
    "code\n",
    "one\u00a0two",
    '{"order":12}',
    "someone@example.com",
    "https://example.com/orders",
    "a".repeat(101),
  ])
    assert.equal(codeOrWithheld(text), WITHHELD_VALUE, JSON.stringify(text));
});

test("each key of a code is a safe key", () => {
  for (const key of ERROR_CODE_KEYS) assert.ok(SAFE_ATTRIBUTE_KEYS.includes(key), key);
});
