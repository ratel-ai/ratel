import assert from "node:assert/strict";
import { test } from "node:test";
import { hostOf, hostStates } from "../domain/hosts";
import { decideEgress } from "../egress";

test("the host of an attribute value, in one form", () => {
  const cases: Array<[string, string | null]> = [
    ["https://API.Example.com:8443/a?q=secret", "api.example.com"],
    ["api.example.com.", "api.example.com"],
    ["api.example.com:443", "api.example.com"],
    ["postgres://db.example.com:5432", "db.example.com"],
    ["http://user:pw@example.com/x", "example.com"],
    ["10.0.0.5:6379", "10.0.0.5"],
    ["[2001:db8::1]:443", "2001:db8::1"],
    ["", null],
    ["not a host", null],
  ];
  for (const [value, host] of cases) assert.equal(hostOf(value), host, value);
});

test("a permission is for one name: not for its parent, its child or its alias", () => {
  const production = new Set(["a.example.com", "b.example.com"]);
  const permit = { host: "example.com", by: "ana", at: new Date(0) };
  assert.deepEqual(
    hostStates(["a.example.com", "x.a.example.com"], production, [permit]).map(
      ({ state }) => state,
    ),
    ["refused", "open"],
  );
});

test("the gateway gets the addresses of each refused host, and of no permitted one", async () => {
  const production = new Set(["p.example.com", "q.example.com", "10.0.0.5", "2001:db8::1"]);
  const permits = [{ host: "q.example.com", by: "ana", at: new Date(0) }];
  const asked: string[] = [];
  const resolve = async (host: string) => {
    asked.push(host);
    return ["93.184.215.1"];
  };
  const decision = await decideEgress(
    ["open.example.com", "q.example.com"],
    production,
    permits,
    resolve,
  );
  assert.ok(decision.ok);
  assert.deepEqual(decision.policy, {
    allow: ["open.example.com", "q.example.com"],
    refused: ["p.example.com"],
    refusedAddresses: ["10.0.0.5", "93.184.215.1"],
  });
  assert.deepEqual(asked, ["p.example.com"]);
});
