import assert from "node:assert/strict";
import { test } from "node:test";
import { keysMadeWith, madeWithLabel } from "./origin";

test("a key's origin reads as how and from where; the host is already in its name", () => {
  const made = keysMadeWith([
    {
      apiKeyId: "k1",
      kind: "code",
      host: "laptop",
      usedAt: new Date("2026-12-10T12:00:00Z"),
      usedFrom: "203.0.113.9",
    },
    { apiKeyId: "k2", kind: "device", host: null, usedAt: null, usedFrom: null },
  ]);
  assert.deepEqual(made.get("k1"), {
    via: "connect_code",
    host: "laptop",
    at: "2026-12-10T12:00:00.000Z",
    from: "203.0.113.9",
  });
  const k1 = made.get("k1");
  const k2 = made.get("k2");
  assert.ok(k1 && k2);
  assert.equal(madeWithLabel(k1), "Connect code · from 203.0.113.9");
  assert.equal(madeWithLabel(k2), "Device approval");
});
