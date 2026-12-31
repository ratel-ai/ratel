import assert from "node:assert/strict";
import { test } from "node:test";
import { decideEgress, type HostDns } from "../egress";
import { hostViews } from "../host-views";

const PRODUCTION = new Set(["p.example.com", "q.example.com"]);
const RECORDS: Record<string, string> = {
  "alias.example.com": "p.example.com",
  "circle.example.com": "circle.example.com",
  "cdn.example.com": "edge.example.net",
};
const DNS: HostDns = {
  addresses: async () => assert.fail("the page asks for no address"),
  aliases: async (host) => (RECORDS[host] ? [RECORDS[host]] : []),
};
const permit = (host: string) => ({ host, by: "ana", at: new Date(0) });
const never = () => new Promise<string[]>(() => undefined);
const states = (views: Array<{ host: string; state: string }>) =>
  Object.fromEntries(views.map(({ host, state }) => [host, state]));

test("each host has the state that a run gives it, with the message of that run", async () => {
  const asked = ["open.example.com", "cdn.example.com", "alias.example.com", "circle.example.com"];
  const views = await hostViews([...asked, "p.example.com"], PRODUCTION, [], DNS);
  assert.deepEqual(states(views), {
    "open.example.com": "open",
    "cdn.example.com": "open",
    "alias.example.com": "alias",
    "circle.example.com": "unclear",
    "p.example.com": "refused",
  });
  for (const { host, message } of views.slice(0, asked.length)) {
    const run = await decideEgress([host], PRODUCTION, [], { ...DNS, addresses: async () => [] });
    assert.equal(message, run.ok ? null : run.message, host);
  }
});

test("an alias of a permitted production host is open", async () => {
  const [view] = await hostViews(["alias.example.com"], PRODUCTION, [permit("p.example.com")], DNS);
  assert.equal(view?.state, "open");
});

test("a host whose DNS answer is lost or late is not checked, and holds back no other host", async () => {
  const dns: HostDns = {
    ...DNS,
    aliases: async (host) => {
      if (host === "slow.example.com") return never();
      if (host === "lost.example.com") throw new Error("ETIMEOUT");
      return DNS.aliases(host);
    },
  };
  const asked = ["slow.example.com", "lost.example.com", "alias.example.com", "open.example.com"];
  const start = Date.now();
  const views = await hostViews(asked, PRODUCTION, [], dns, 50);
  assert.ok(Date.now() - start < 1_000);
  assert.deepEqual(states(views), {
    "slow.example.com": "unchecked",
    "lost.example.com": "unchecked",
    "alias.example.com": "alias",
    "open.example.com": "open",
  });
});

test("after the time limit there is no new DNS question", async () => {
  let asked = 0;
  const dns: HostDns = {
    ...DNS,
    aliases: async () => {
      asked++;
      await new Promise((resolve) => setTimeout(resolve, 40));
      return [`h${asked}.example.net`];
    },
  };
  await hostViews(["open.example.com"], PRODUCTION, [], dns, 10);
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(asked, 1);
});

test("there is a DNS question only for a host that a closed production name can stand behind", async () => {
  const dns: HostDns = { ...DNS, aliases: async () => assert.fail("no question") };
  const open = ["open.example.com"];
  assert.deepEqual(await hostViews([], PRODUCTION, [], dns), []);
  for (const production of [new Set<string>(), new Set(["10.0.0.5", "2001:db8::1"])]) {
    assert.deepEqual(states(await hostViews(open, production, [], dns)), {
      "open.example.com": "open",
    });
  }
  const all = [...PRODUCTION].map(permit);
  assert.deepEqual(states(await hostViews(open, PRODUCTION, all, dns)), {
    "open.example.com": "open",
  });
  assert.deepEqual(states(await hostViews(["p.example.com"], PRODUCTION, [], dns)), {
    "p.example.com": "refused",
  });
  // Traces that were not read: no host opens.
  assert.deepEqual(states(await hostViews(open, null, [], dns)), { "open.example.com": "refused" });
});

test("with the aliases left for later, a host that needs them is being checked, and not open", async () => {
  const views = await hostViews(["open.example.com", "p.example.com"], PRODUCTION, [], null);
  assert.deepEqual(states(views), { "open.example.com": "checking", "p.example.com": "refused" });
});
