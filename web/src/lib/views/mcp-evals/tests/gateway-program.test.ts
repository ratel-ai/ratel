import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { after, afterEach, before, test } from "node:test";
import tls from "node:tls";
import { pathToFileURL } from "node:url";
import { GATEWAY_PROGRAM } from "../server/gateway-program";

/** The gateway as the VM gets it, with DNS and the connections of the test in place of real ones. */

const PROD = "api.prod.example";
const POLICY = { allow: ["open.example", "alias.example"], refused: [PROD], refusedAddresses: [] };
const RECORDS: Record<string, { a?: string[]; cname?: string }> = {
  "open.example": { a: ["93.184.215.14"] },
  [PROD]: { a: ["93.184.215.99"] },
  "alias.example": { cname: PROD, a: ["93.184.215.99"] },
};

// biome-ignore lint/suspicious/noExplicitAny: a program with no types
let gateway: any;
let dir = "";
const open: Array<{ close(): unknown }> = [];

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "ratel-gateway-"));
  writeFileSync(join(dir, "gateway.mjs"), GATEWAY_PROGRAM);
  gateway = await import(pathToFileURL(join(dir, "gateway.mjs")).href);
});
after(() => rmSync(dir, { recursive: true, force: true }));
afterEach(() => {
  for (const one of open.splice(0)) one.close();
});

const dns = (records: typeof RECORDS = RECORDS) => ({
  a: async (name: string) => (net.isIP(name) ? [name] : (records[name]?.a ?? [])),
  cname: async (name: string) => (records[name]?.cname ? [records[name].cname] : []),
});

const decide = (name: string | null, over: object = {}, records = RECORDS) =>
  gateway.decide(name, { ...POLICY, ...over }, dns(records));

test("a permitted host passes, in any case and with a dot at its end", async () => {
  for (const name of ["open.example", "OPEN.example."]) {
    assert.deepEqual(await decide(name), { ok: true, address: "93.184.215.14" });
  }
});

test("an alias of a refused host, by CNAME or by address, does not pass", async () => {
  assert.equal((await decide("alias.example")).reason, "an alias of a refused host");
  const byAddress = { ...RECORDS, "alias.example": { a: ["93.184.215.99"] } };
  assert.equal(
    (await decide("alias.example", {}, byAddress)).reason,
    "an address of a refused host",
  );
  // One of two addresses is enough: a client may choose either.
  const mixed = { ...RECORDS, "alias.example": { a: ["93.184.215.14", "93.184.215.99"] } };
  assert.equal((await decide("alias.example", {}, mixed)).ok, false);
  // The VM may not resolve a refused name. Ratel gives its addresses then.
  const unresolved = { "alias.example": { a: ["93.184.215.99"] } };
  const known = { refusedAddresses: ["93.184.215.99"] };
  assert.equal((await decide("alias.example", known, unresolved)).ok, false);
});

test("a long or circular chain of aliases does not pass", async () => {
  const loop = { "open.example": { cname: "open.example", a: ["93.184.215.14"] } };
  assert.equal((await decide("open.example", {}, loop)).reason, "too many aliases");
});

test("a host that is not on the list, an IP address and an empty name do not pass", async () => {
  for (const name of ["other.example", "sub.open.example", "93.184.215.14", "", null, "::1"]) {
    assert.equal((await decide(name)).ok, false, String(name));
  }
  assert.equal((await decide(PROD, { allow: [PROD] })).reason, "a refused host");
});

test("a permitted name with an address that is not public does not pass", async () => {
  for (const address of [
    "127.0.0.1",
    "10.1.2.3",
    "172.17.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
  ]) {
    const records = { "open.example": { a: ["93.184.215.14", address] } };
    assert.equal(
      (await decide("open.example", {}, records)).reason,
      "not a public address",
      address,
    );
  }
});

test("a DNS failure refuses the connection", async () => {
  const broken = { a: async () => Promise.reject(new Error("no")), cname: async () => [] };
  await assert.rejects(gateway.decide("open.example", POLICY, broken));
});

async function listen(server: net.Server): Promise<number> {
  open.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

test("TLS passes by its server name, and a refused name reaches nothing", async () => {
  const hellos: Buffer[] = [];
  const upstream = await listen(
    net.createServer((socket) => {
      socket.on("error", () => undefined);
      socket.once("data", (data) => {
        hellos.push(data);
        socket.destroy();
      });
    }),
  );
  const targets: Array<{ host: string; port: number }> = [];
  const connect = (to: { host: string; port: number }) => {
    targets.push(to);
    return net.connect(upstream, "127.0.0.1");
  };
  const port = await listen(gateway.tlsGateway(POLICY, dns(), connect, () => undefined));
  const dial = (options: tls.ConnectionOptions) =>
    new Promise<void>((resolve) => {
      const socket = tls.connect({ port, host: "127.0.0.1", ...options });
      socket.on("error", () => undefined);
      socket.on("close", () => resolve());
    });
  await dial({ servername: "open.example" });
  assert.deepEqual(targets, [{ host: "93.184.215.14", port: 443 }]);
  assert.equal(gateway.serverNameOf(hellos[0]), "open.example");
  await dial({ servername: "alias.example" });
  await dial({ servername: PROD });
  await dial({}); // no server name, as a client that calls an IP address
  assert.equal(targets.length, 1);
});

test("a ClientHello in small parts, or a cut or wrong one, gives no other name", () => {
  // Every prefix of a hello asks for more bytes. Every changed byte gives a name or null, no throw.
  const hello = clientHello("open.example");
  assert.equal(gateway.serverNameOf(hello), "open.example");
  for (let size = 0; size < hello.length; size++) {
    assert.equal(gateway.serverNameOf(hello.subarray(0, size)), undefined, String(size));
  }
  for (let at = 0; at < hello.length; at++) {
    const changed = Buffer.from(hello);
    changed[at] = (changed[at] ?? 0) ^ 0xff;
    const name = gateway.serverNameOf(changed);
    assert.ok(name === undefined || name === null || typeof name === "string");
  }
  assert.equal(gateway.serverNameOf(Buffer.from("GET / HTTP/1.1\r\n\r\n")), null);
});

test("HTTP decides for each request of a connection, and follows no redirect", async () => {
  const seen: string[] = [];
  const upstream = await listen(
    http.createServer((request, response) => {
      seen.push(String(request.headers.host));
      response.writeHead(302, { location: `http://${PROD}/` });
      response.end();
    }),
  );
  const connect = () => net.connect(upstream, "127.0.0.1");
  const port = await listen(gateway.httpGateway(POLICY, dns(), connect, () => undefined));
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  open.push({ close: () => agent.destroy() });
  const get = (host: string, path = "/") =>
    new Promise<http.IncomingMessage>((resolve, reject) => {
      http
        .get({ port, host: "127.0.0.1", path, agent, headers: { host } }, (answer) => {
          answer.resume();
          answer.on("end", () => resolve(answer));
        })
        .on("error", reject);
    });
  const first = await get("open.example");
  assert.deepEqual([first.statusCode, first.headers.location], [302, `http://${PROD}/`]);
  assert.equal((await get(PROD)).statusCode, 403);
  assert.equal((await get("open.example:8443")).statusCode, 403);
  assert.equal((await get("open.example", `http://${PROD}/`)).statusCode, 403);
  assert.deepEqual(seen, ["open.example"]);
});

async function send(port: number, message: unknown) {
  const answer = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(message),
  });
  return (await answer.json()) as Record<string, unknown>;
}

test("a server over HTTP: JSON, an event stream that stays open, and its headers", async () => {
  const seen: http.IncomingHttpHeaders[] = [];
  const server = await listen(
    http.createServer((request, response) => {
      seen.push(request.headers);
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        const { id, method } = JSON.parse(body);
        if (method === "stream") {
          response.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "s1" });
          response.write(`event: message\ndata: {"jsonrpc":"2.0","method":"notifications/x"}\n\n`);
          response.write(`data: {"jsonrpc":"2.0","id":${id},"result":{"n":1}}\n\n`);
          return; // it never ends
        }
        if (method === "large") {
          response.writeHead(200, { "content-type": "application/json" });
          return response.end("x".repeat(gateway.MAX_ANSWER_BYTES + 1));
        }
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ jsonrpc: "2.0", id, result: {} }));
      });
    }),
  );
  const target = { host: "127.0.0.1", port: server, path: "/mcp" };
  const port = await listen(gateway.frontServer(gateway.overHttp(target, "test-token")));
  const streamed = await send(port, { jsonrpc: "2.0", id: 7, method: "stream" });
  assert.deepEqual(streamed, {
    status: 200,
    session: "s1",
    message: { jsonrpc: "2.0", id: 7, result: { n: 1 } },
  });
  assert.equal(seen[0]?.authorization, "Bearer test-token");
  assert.equal(seen[0]?.host, `localhost:${server}`);
  const plain = await send(port, { jsonrpc: "2.0", id: 8, method: "ping" });
  assert.deepEqual(plain.message, { jsonrpc: "2.0", id: 8, result: {} });
  assert.equal((await send(port, { jsonrpc: "2.0", id: 9, method: "large" })).tooLarge, true);
});

test("a server over stdio: answers by id, and a request of the server is refused", async () => {
  const toServer = new PassThrough();
  const fromServer = new PassThrough();
  const written: Array<Record<string, unknown>> = [];
  toServer.setEncoding("utf8");
  toServer.on("data", (text: string) => {
    for (const line of text.trim().split("\n")) {
      const message = JSON.parse(line);
      written.push(message);
      if (message.method === "echo") {
        fromServer.write("a log line that is no JSON\n");
        fromServer.write('{"jsonrpc":"2.0","id":"s","method":"sampling/createMessage"}\n');
        const answer = JSON.stringify({ jsonrpc: "2.0", id: message.id, result: message.params });
        fromServer.write(answer.slice(0, 10));
        fromServer.write(`${answer.slice(10)}\n`);
      }
      if (message.method === "large") fromServer.write("x".repeat(gateway.MAX_ANSWER_BYTES + 1));
    }
  });
  const port = await listen(gateway.frontServer(gateway.overStdio(toServer, fromServer)));
  const [one, two] = await Promise.all([
    send(port, { jsonrpc: "2.0", id: 1, method: "echo", params: "a" }),
    send(port, { jsonrpc: "2.0", id: 2, method: "echo", params: "b" }),
  ]);
  assert.deepEqual(
    [(one.message as { result: string }).result, (two.message as { result: string }).result],
    ["a", "b"],
  );
  assert.ok(written.some(({ id, error }) => id === "s" && error));
  assert.equal((await send(port, { jsonrpc: "2.0", method: "notifications/x" })).status, 202);
  assert.equal((await send(port, { jsonrpc: "2.0", id: 3, method: "large" })).tooLarge, true);
  const pending = send(port, { jsonrpc: "2.0", id: 4, method: "never" });
  await new Promise((resolve) => setImmediate(resolve));
  while (!written.some(({ id }) => id === 4)) await new Promise((r) => setImmediate(r));
  fromServer.destroy();
  assert.equal((await pending).status, 502);
});

/** The first record of a TLS connection to this name. */
function clientHello(name: string): Buffer {
  const host = Buffer.from(name);
  const u16 = (value: number) => Buffer.from([value >> 8, value & 255]);
  const sni = Buffer.concat([u16(host.length + 3), Buffer.from([0]), u16(host.length), host]);
  const other = Buffer.concat([u16(43), u16(3), Buffer.from([2, 3, 4])]);
  const extensions = Buffer.concat([other, u16(0), u16(sni.length), sni]);
  const body = Buffer.concat([
    u16(0x0303),
    Buffer.alloc(32, 7),
    Buffer.from([0]),
    u16(2),
    u16(0x1301),
    Buffer.from([1, 0]),
    u16(extensions.length),
    extensions,
  ]);
  const handshake = Buffer.concat([Buffer.from([1, 0]), u16(body.length), body]);
  return Buffer.concat([Buffer.from([22, 3, 1]), u16(handshake.length), handshake]);
}
