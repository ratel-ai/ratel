import assert from "node:assert/strict";
import { test } from "node:test";
import { type HostView, hostOf, hostStates, withAliases } from "../domain/hosts";
import { decideEgress, type HostDns } from "../egress";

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
  const dns: HostDns = {
    addresses: async (host) => {
      asked.push(host);
      return ["93.184.215.1"];
    },
    aliases: async () => [],
  };
  const decision = await decideEgress(
    ["open.example.com", "q.example.com"],
    production,
    permits,
    dns,
  );
  assert.ok(decision.ok);
  assert.deepEqual(decision.policy, {
    allow: ["open.example.com", "q.example.com"],
    refused: ["p.example.com"],
    refusedAddresses: ["10.0.0.5", "93.184.215.1"],
  });
  assert.deepEqual(asked, ["p.example.com"]);
});

const OPEN = "open.example.com";
const PRODUCTION = new Set(["p.example.com"]);

/** Decides about {@link OPEN} with these CNAME records. A name with no record has none. */
function decideWith(
  records: Record<string, string>,
  { asked = [OPEN], production = PRODUCTION, permitted = [] as string[] } = {},
) {
  const permits = permitted.map((host) => ({ host, by: "ana", at: new Date(0) }));
  return decideEgress(asked, production, permits, {
    addresses: async () => [],
    aliases: async (host) => (records[host] ? [records[host]] : []),
  });
}

test("a host with no alias, or with an alias that is no production host, opens", async () => {
  const cases: Array<Record<string, string>> = [{}, { [OPEN]: "cdn.example.net" }];
  for (const records of cases) {
    const decision = await decideWith(records);
    assert.ok(decision.ok);
    assert.deepEqual(decision.policy.allow, [OPEN]);
  }
});

test("an alias of a production host stops the run, at each step and in each form", async () => {
  const chains: Array<Record<string, string>> = [
    { [OPEN]: "p.example.com" },
    { [OPEN]: "P.Example.COM." },
    {
      [OPEN]: "One.example.net.",
      "one.example.net": "two.example.net",
      "two.example.net": "p.example.com",
    },
    // The production host has an alias of its own, and the chain goes on.
    { [OPEN]: "p.example.com", "p.example.com": "cdn.example.net" },
  ];
  for (const records of chains) {
    const decision = await decideWith(records);
    assert.ok(!decision.ok);
    assert.deepEqual(decision.refused, ["p.example.com"]);
    assert.match(decision.message, /open\.example\.com is an alias of p\.example\.com/);
    assert.match(decision.message, /Take open\.example\.com off the eval profile/);
    assert.match(decision.message, /add p\.example\.com to its hosts, and let a person permit it/);
  }
});

test("each alias of a production host is in the message", async () => {
  const decision = await decideWith(
    { "a.example.com": "p.example.com", "b.example.com": "q.example.com" },
    {
      asked: ["a.example.com", OPEN, "b.example.com"],
      production: new Set(["p.example.com", "q.example.com"]),
    },
  );
  assert.ok(!decision.ok);
  assert.deepEqual(decision.refused, ["p.example.com", "q.example.com"]);
  assert.match(decision.message, /a\.example\.com is an alias of p\.example\.com/);
  assert.match(decision.message, /b\.example\.com is an alias of q\.example\.com/);
});

test("each production host of one chain is in the message", async () => {
  const records = { [OPEN]: "p.example.com", "p.example.com": "q.example.com" };
  const production = new Set(["p.example.com", "q.example.com"]);
  const decision = await decideWith(records, { production });
  assert.ok(!decision.ok);
  assert.deepEqual(decision.refused, ["p.example.com", "q.example.com"]);
  assert.match(
    decision.message,
    /open\.example\.com is an alias of p\.example\.com and q\.example\.com\. .*Take open\.example\.com off.* let a person permit each one/,
  );
});

test("an alias of a production host that a person permitted opens", async () => {
  const production = new Set(["p.example.com", "q.example.com"]);
  const records = { [OPEN]: "p.example.com" };
  assert.ok((await decideWith(records, { production, permitted: ["p.example.com"] })).ok);
  // The permission is for the production host: not for the alias, and not for the next name.
  assert.ok(!(await decideWith(records, { production, permitted: [OPEN] })).ok);
  const next = { ...records, "p.example.com": "q.example.com" };
  assert.ok(!(await decideWith(next, { production, permitted: ["p.example.com"] })).ok);
});

test("aliases that go in a circle, or that are too many, open no host", async () => {
  const chain = (steps: number) =>
    Object.fromEntries(
      Array.from({ length: steps }, (_, n) => [
        n === 0 ? OPEN : `h${n}.example.net`,
        `h${n + 1}.example.net`,
      ]),
    );
  assert.ok((await decideWith(chain(10))).ok);
  for (const records of [chain(11), { [OPEN]: "a.example.net", "a.example.net": OPEN }]) {
    const decision = await decideWith(records);
    assert.ok(!decision.ok);
    assert.match(decision.message, /could not follow the aliases of open\.example\.com/);
  }
});

test("a lost answer about an alias names the host, and opens no host", async () => {
  const decision = await decideEgress([OPEN], PRODUCTION, [], {
    addresses: async () => [],
    aliases: async () => Promise.reject(new Error("ETIMEOUT")),
  });
  assert.ok(!decision.ok);
  assert.match(decision.message, /aliases of open\.example\.com, so it opens no host/);
});

test("with no permitted host or no production host, there is no DNS question", async () => {
  const never = async () => assert.fail("no question");
  const dns: HostDns = { addresses: never, aliases: never };
  assert.ok((await decideEgress([], PRODUCTION, [], dns)).ok);
  assert.ok((await decideEgress([OPEN], new Set(), [], dns)).ok);
});

test("the questions of a run go out together, at most 20 at a time", async () => {
  let open = 0;
  let most = 0;
  const slow = async () => {
    most = Math.max(most, ++open);
    await new Promise((resolve) => setImmediate(resolve));
    open--;
    return [];
  };
  const names = (prefix: string) =>
    Array.from({ length: 50 }, (_, n) => `${prefix}${n}.example.com`);
  await decideEgress(names("a"), new Set(names("p")), [], { addresses: slow, aliases: slow });
  assert.equal(most, 20);
});

test("the page keeps what it knows about a host until the next answer, and never says open too soon", () => {
  const view = (host: string, state: HostView["state"], message: string | null = null) => ({
    host,
    state,
    permit: null,
    message,
  });
  const loaded = [view("a.example.com", "checking"), view("b.example.com", "checking")];
  const production = view("p.example.com", "refused");
  const read = [view("a.example.com", "alias", "an alias"), view("gone.example.com", "open")];
  // An old "open" can be wrong now, for example after a person took a permission back.
  const old = [view("a.example.com", "open"), view("b.example.com", "unchecked")];
  assert.deepEqual(withAliases(loaded, { hosts: old, pending: true }), loaded);
  assert.deepEqual(withAliases(loaded, { hosts: old, pending: false }), old);

  const first = withAliases([...loaded, production], { hosts: [], pending: true });
  assert.deepEqual(
    first.map(({ state }) => state),
    ["checking", "checking", "refused"],
  );
  const next = withAliases([...loaded, production], { hosts: read, pending: true });
  assert.deepEqual(next, [read[0], loaded[1], production]);
  const done = withAliases([...loaded, production], { hosts: read, pending: false });
  assert.deepEqual(done, [read[0], view("b.example.com", "unchecked"), production]);
  // The permission is of the page: the answer can be older.
  const permit = { by: "ana", at: "2026-12-30T00:00:00.000Z" };
  const [permitted] = withAliases([{ ...loaded[0], permit } as HostView], {
    hosts: read,
    pending: false,
  });
  assert.deepEqual(permitted, { ...read[0], permit });
});
