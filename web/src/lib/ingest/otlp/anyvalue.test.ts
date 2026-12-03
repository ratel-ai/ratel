import assert from "node:assert/strict";
import { test } from "node:test";
import { anyValueToJs, keyValuesToMap } from "./anyvalue";

test("a list of keys and values is a map, the later key wins", () => {
  assert.deepEqual(
    keyValuesToMap([
      { key: "app.plan", value: { stringValue: "free" } },
      { key: "app.plan", value: { stringValue: "pro" } },
      { key: "app.seats", value: { intValue: "3" } },
      { key: "", value: { stringValue: "no key" } },
    ]),
    { "app.plan": "pro", "app.seats": 3 },
  );
});

test("a key named __proto__ never changes a map: the map keeps its own keys only", () => {
  const hidden = { kvlistValue: { values: [{ key: "app.hidden", value: { stringValue: "x" } }] } };
  const map = keyValuesToMap([
    { key: "__proto__", value: hidden },
    { key: "app.plan", value: { stringValue: "pro" } },
  ]);
  assert.equal(Object.getPrototypeOf(map), Object.prototype);
  assert.deepEqual(Object.keys(map), ["app.plan"]);
  assert.equal(map["app.hidden"], undefined);
  const nested = anyValueToJs({
    kvlistValue: { values: [{ key: "__proto__", value: hidden }] },
  }) as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(nested), Object.prototype);
  assert.equal(nested["app.hidden"], undefined);
});
