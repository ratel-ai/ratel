import assert from "node:assert/strict";
import { test } from "node:test";
import { argsHash, canonicalJson, nearestRecordings } from "./args";
import { createRecordingRedactor, REDACTED } from "./redact";

test("canonical JSON sorts keys at each depth, so the hash ignores key order", () => {
  assert.equal(
    canonicalJson({ b: 1, a: { d: [2, { z: 1, y: 2 }], c: 3 } }),
    '{"a":{"c":3,"d":[2,{"y":2,"z":1}]},"b":1}',
  );
  assert.equal(argsHash({ a: 1, b: 2 }), argsHash({ b: 2, a: 1 }));
  assert.notEqual(argsHash({ a: 1 }), argsHash({ a: 2 }));
});

test("the nearest recordings share the most leaf values with the args", () => {
  const recordings = [
    { args: { city: "Rome", days: 3 }, result: 1 },
    { args: { city: "Paris", days: 5 }, result: 2 },
    { args: { city: "paris", days: 3 }, result: 3 },
    { args: { other: true }, result: 4 },
  ];
  const nearest = nearestRecordings({ city: "Paris", days: 3 }, recordings, 2);
  assert.deepEqual(
    nearest.map((r) => r.result),
    [3, 1],
  );
});

test("the redactor applies the SDK rules to known secrets: variants, keys, short values kept", () => {
  const redactor = createRecordingRedactor(["s3cr3t-value", "abc"]);
  const out = redactor.json({
    note: "token is s3cr3t-value",
    encoded: encodeURIComponent("s3cr3t-value"),
    base64: Buffer.from("s3cr3t-value").toString("base64"),
    "s3cr3t-value": "as a key",
    short: "abc stays",
  });
  assert.deepEqual(out, {
    note: `token is ${REDACTED}`,
    encoded: REDACTED,
    base64: REDACTED,
    [REDACTED]: "as a key",
    short: "abc stays",
  });
});

test("the redactor removes credentials it does not know: by key, by shape and in URLs", () => {
  const redactor = createRecordingRedactor();
  const out = redactor.json({
    query: "refund order 42",
    api_key: "anything-at-all",
    headers: { Authorization: "Bearer abcdefghijklmnop", accept: "json" },
    text: "use sk-ant-api03-abcdefghijklmnopqrstuvwx and ghp_abcdefghijklmnopqrstuvwxyz0123",
    url: "https://user:hunter2@example.com/path?token=xyz&page=2",
    count: 3,
  });
  assert.equal(out.query, "refund order 42");
  assert.equal(out.api_key, REDACTED);
  assert.equal(out.headers.Authorization, REDACTED);
  assert.equal(out.headers.accept, "json");
  assert.equal(out.text, `use ${REDACTED} and ${REDACTED}`);
  assert.ok(!out.url.includes("hunter2") && !out.url.includes("xyz"), out.url);
  assert.ok(out.url.includes("page=2"));
  assert.equal(out.count, 3);
});

test("the redactor removes real Ratel keys: secret and publishable, whatever their random part", () => {
  const redactor = createRecordingRedactor();
  for (const key of [
    "rtl_-a_B9cDeFgHiJkLmNoPqRsTuVwXyZ01234",
    "rtl_Ab9cDeFgHiJkLmNoPqRsTuVwXyZ0123-",
    "rtl_pub_Ab9cDeFgHiJkLmNoPqRsTuVwXyZ0123-",
  ]) {
    assert.equal(redactor.text(`key ${key} end`), `key ${REDACTED} end`, key);
  }
});

test("the redactor redacts credential keys inside JSON text, as in MCP content[].text", () => {
  const redactor = createRecordingRedactor();
  const out = redactor.json({
    content: [{ type: "text", text: JSON.stringify({ user: "ada", api_key: "plain-value-9" }) }],
    plain: '{"kept":  "as written"}',
  });
  assert.deepEqual(JSON.parse(out.content[0].text), { user: "ada", api_key: REDACTED });
  assert.equal(out.plain, '{"kept":  "as written"}');
});
