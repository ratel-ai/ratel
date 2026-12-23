import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseServerLinks, LINK_THRESHOLD, type ServerProfile } from "./score";

const server = (id: string, over: Partial<ServerProfile> = {}): ServerProfile => ({
  id,
  name: null,
  packageName: null,
  folder: "",
  repository: "acme/code",
  tools: [],
  possibleTools: [],
  ...over,
});
const names = (n: number, prefix = "tool") => Array.from({ length: n }, (_, i) => `${prefix}_${i}`);
const linked = (choice: ReturnType<typeof chooseServerLinks>) =>
  Object.fromEntries(choice.links.map((link) => [link.serverId, link.serverKey]));

test("a server shaped like ratel-app links by its tools: a computed name, a registry, another service name", () => {
  const traced = names(123);
  const choice = chooseServerLinks(
    [
      server("web", {
        packageName: "platform",
        folder: "web",
        repository: "ratel-ai/ratel",
        tools: ["whoami"],
        // One traced tool is not in the code, and most of the code's tools were never called.
        possibleTools: [...traced.slice(1), ...names(120, "never_called")],
      }),
    ],
    [{ serverKey: "ratel-app", tools: traced }],
  );
  assert.deepEqual(linked(choice), { web: "ratel-app" });
  assert.equal(choice.links[0].source, "tools");
  assert.deepEqual(
    choice.links[0].reasons.map((reason) => [reason.signal, reason.text]),
    [
      ["tools", "its code names 122 of the 123 tools in the traces"],
      ["package", "ratel-app is named after its repository (ratel)"],
    ],
  );
});

test("names alone never link, whatever they match", () => {
  const choice = chooseServerLinks(
    [server("a", { name: "acme-docs", packageName: "acme-docs", repository: "acme/acme-docs" })],
    [{ serverKey: "acme-docs", tools: names(5) }],
  );
  assert.deepEqual(choice.links, []);
  assert.equal(choice.unlinked[0].kind, "weak");
  assert.match(choice.unlinked[0].text, /55% sure.*needs 60%/);
  assert.deepEqual(choice.unlinked[0].candidates, [{ serverKey: "acme-docs", score: 0.55 }]);
});

test("one common tool name never links, and two link only with the name of the server", () => {
  const keys = [{ serverKey: "docs", tools: ["search", "fetch"] }];
  const tools = ["search", "fetch"];
  assert.deepEqual(chooseServerLinks([server("a", { tools })], keys).links, []);
  // The package and the repository can have the name of the company: they do not replace the name.
  const packaged = chooseServerLinks([server("a", { tools, packageName: "docs" })], keys);
  assert.deepEqual(packaged.links, []);
  assert.match(packaged.unlinked[0].text, /55% sure/);
  const one = [{ serverKey: "docs", tools: ["search"] }];
  assert.deepEqual(chooseServerLinks([server("a", { tools, name: "docs" })], one).links, []);
  // A name that every server can have is no name.
  const generic = [{ serverKey: "mcp-server", tools }];
  assert.deepEqual(
    chooseServerLinks([server("a", { tools, name: "mcp-server" })], generic).links,
    [],
  );
  assert.deepEqual(linked(chooseServerLinks([server("a", { tools, name: "Docs MCP" })], keys)), {
    a: "docs",
  });
});

test("tools that the code does not show are no conflict: ten matches link at any share", () => {
  const code = names(10);
  const choice = chooseServerLinks(
    [server("a", { tools: code })],
    [{ serverKey: "big", tools: [...code, ...names(200, "dynamic")] }],
  );
  assert.deepEqual(linked(choice), { a: "big" });
});

test("two servers that match a key equally: neither links, and both say why", () => {
  const tools = names(6);
  const choice = chooseServerLinks(
    [server("a", { name: "one", tools }), server("b", { name: "two", tools })],
    [{ serverKey: "prod", tools }],
  );
  assert.deepEqual(choice.links, []);
  assert.deepEqual(
    choice.unlinked.map((one) => [one.serverId, one.kind]),
    [
      ["a", "tie"],
      ["b", "tie"],
    ],
  );
  assert.match(choice.unlinked[0].text, /one and two match prod equally/);
});

test("a server that matches two keys equally: it links to neither, and no worse server takes them", () => {
  const tools = names(6);
  const choice = chooseServerLinks(
    [server("a", { tools }), server("b", { tools: tools.slice(0, 5) })],
    [
      { serverKey: "prod", tools },
      { serverKey: "staging", tools },
    ],
  );
  assert.deepEqual(choice.links, []);
  assert.deepEqual(
    choice.unlinked.map((one) => one.kind),
    ["tie", "taken"],
  );
});

test("the name breaks a tie of tools, and each server gets its own key", () => {
  const tools = names(6);
  const choice = chooseServerLinks(
    [server("a", { name: "orders", tools }), server("b", { name: "billing", tools })],
    [
      { serverKey: "billing-mcp", tools },
      { serverKey: "orders-mcp", tools },
    ],
  );
  assert.deepEqual(linked(choice), { a: "orders-mcp", b: "billing-mcp" });
});

test("a server that shares some tools does not tie with the one that has them all", () => {
  const tools = names(30);
  const choice = chooseServerLinks(
    [server("copy", { tools: tools.slice(0, 12) }), server("real", { tools })],
    [{ serverKey: "prod", tools }],
  );
  assert.deepEqual(linked(choice), { real: "prod" });
  assert.equal(choice.unlinked[0].kind, "taken");
});

test("a key that a person linked goes to no other server", () => {
  const tools = names(6);
  const choice = chooseServerLinks(
    [server("a", { tools })],
    [{ serverKey: "prod", tools }],
    new Set(["prod"]),
  );
  assert.deepEqual(choice.links, []);
  assert.equal(choice.unlinked[0].kind, "no-keys");
  const other = { serverKey: "other", tools: ["x"] };
  const beside = chooseServerLinks([server("a", { tools })], [other], new Set(["prod"]));
  assert.match(beside.unlinked[0].text, /1 is linked by hand/);
});

test("for any servers and keys, a link is one to one, over the threshold and never on two names", () => {
  // A fixed pseudo-random sequence: the same cases on each run.
  let seed = 7;
  const next = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed % n;
  };
  const pick = () => names(8).filter(() => next(2) === 0);
  for (let round = 0; round < 300; round++) {
    const servers = Array.from({ length: 1 + next(4) }, (_, i) =>
      server(`s${i}`, { name: `n${next(3)}`, tools: pick(), possibleTools: pick() }),
    );
    const keys = Array.from({ length: 1 + next(4) }, (_, i) => ({
      serverKey: `n${i}`,
      tools: pick(),
    }));
    const { links, unlinked } = chooseServerLinks(servers, keys);
    assert.equal(new Set(links.map((link) => link.serverKey)).size, links.length);
    assert.equal(links.length + unlinked.length, servers.length);
    for (const link of links) {
      assert.ok(link.score >= LINK_THRESHOLD);
      assert.ok(link.reasons.some((reason) => reason.signal === "tools"));
    }
    // The order of the input changes nothing.
    const again = chooseServerLinks([...servers].reverse(), [...keys].reverse());
    assert.deepEqual(linked(again), linked({ links, unlinked }));
  }
});
