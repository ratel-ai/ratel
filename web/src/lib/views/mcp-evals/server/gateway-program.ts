/**
 * The gateway of a server container: the one neighbour that the container has. It is a program of
 * Ratel for Node, with no dependency, in a container of its own. `server-container.ts` writes it
 * into the VM and starts it. It does two things.
 *
 * 1. **Out.** The network of the server container has no route out. The names of the permitted
 *    hosts point to this gateway, which passes TLS on port 443 by its server name (SNI) and HTTP
 *    on port 80 by its `Host`. It takes a name only when it is on the list, resolves the name
 *    itself, and connects to the address that it checked. It refuses an address that a refused
 *    host has, a CNAME chain that names a refused host, and each address that is not public. So a
 *    redirect, a raw IP address and an alias of a refused host all end here.
 * 2. **In.** `POST /mcp` takes one JSON-RPC message from Ratel and gives it to the server, over
 *    Streamable HTTP, or over the stdin and stdout of a server that uses only stdio (two FIFOs).
 *    The answer is one JSON envelope with a size limit, whatever the server sends.
 *
 * It is a text, because it runs outside of this app. It exports its parts, so the tests import it
 * (`tests/gateway-program.test.ts`). It has no template literal and no backslash escape that this
 * text would change (`String.raw`).
 */
export const GATEWAY_PROGRAM = String.raw`
import { createReadStream, createWriteStream, readFileSync } from "node:fs";
import { Resolver } from "node:dns/promises";
import http from "node:http";
import net from "node:net";

const MAX_HELLO_BYTES = 16 * 1024 + 5;
const HELLO_TIMEOUT_MS = 10000;
const IDLE_TIMEOUT_MS = 120000;
const DNS_TTL_MS = 30000;
const MAX_CNAMES = 10;
export const MAX_ANSWER_BYTES = 1024 * 1024;

/** A host name in one form: lower case, with no dot at its end. */
export function hostName(text) {
  return String(text || "").trim().toLowerCase().replace(/\.$/, "");
}

/** The addresses that no permitted host may have: they are in the VM or its network. */
const blocked = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4],
  ["240.0.0.0", 4],
]) blocked.addSubnet(address, prefix, "ipv4");

export function isPublicIpv4(address) {
  return net.isIPv4(address) && !blocked.check(address, "ipv4");
}

/**
 * Whether the gateway passes a name, and the address that it connects to. The answer names no
 * address. Only IPv4: the containers have no IPv6.
 */
export async function decide(name, policy, dns) {
  const host = hostName(name);
  if (!host || net.isIP(host)) return { ok: false, reason: "no host name" };
  const refused = new Set(policy.refused.map(hostName));
  if (!policy.allow.map(hostName).includes(host)) return { ok: false, reason: "not permitted" };
  if (refused.has(host)) return { ok: false, reason: "a refused host" };
  let alias = host;
  for (let step = 0; step <= MAX_CNAMES; step++) {
    const next = (await dns.cname(alias))[0];
    if (!next) break;
    if (step === MAX_CNAMES) return { ok: false, reason: "too many aliases" };
    alias = hostName(next);
    if (refused.has(alias)) return { ok: false, reason: "an alias of a refused host" };
  }
  const addresses = await dns.a(host);
  if (addresses.length === 0) return { ok: false, reason: "no address" };
  const taken = new Set(policy.refusedAddresses);
  // The VM may not resolve a host that it cannot call. Ratel gave the addresses that it read.
  const read = await Promise.all([...refused].map((one) => dns.a(one).catch(() => [])));
  for (const address of read.flat()) taken.add(address);
  // Each address of the name counts: one that a refused host has makes the name an alias of it.
  if (addresses.some((address) => taken.has(address))) {
    return { ok: false, reason: "an address of a refused host" };
  }
  if (!addresses.every(isPublicIpv4)) return { ok: false, reason: "not a public address" };
  return { ok: true, address: addresses[0] };
}

/**
 * DNS of the VM. A name with no record gives none. Another failure refuses the connection. An
 * answer counts for a short time: there can be many refused hosts, and each connection asks.
 */
export function systemDns() {
  const known = new Map();
  const once = (key, ask) => {
    const found = known.get(key);
    if (found && found.until > Date.now()) return found.answer;
    const answer = ask();
    known.set(key, { answer, until: Date.now() + DNS_TTL_MS });
    answer.catch(() => known.delete(key));
    return answer;
  };
  const resolver = new Resolver({ timeout: 5000, tries: 2 });
  const none = (error) => {
    if (error && (error.code === "ENODATA" || error.code === "ENOTFOUND")) return [];
    throw error;
  };
  return {
    a: (name) => once("a " + name, () => resolver.resolve4(name).catch(none)),
    cname: (name) => once("cname " + name, () => resolver.resolveCname(name).catch(none)),
  };
}

/**
 * The server name of a TLS ClientHello: a text, null when it has none or is no ClientHello, or
 * undefined when more bytes must come.
 */
export function serverNameOf(data) {
  if (data.length < 5) return data.length > 0 && data[0] !== 22 ? null : undefined;
  if (data[0] !== 22) return null;
  const end = 5 + data.readUInt16BE(3);
  if (data.length < end) return end > MAX_HELLO_BYTES ? null : undefined;
  try {
    if (data[5] !== 1) return null;
    let at = 5 + 4 + 2 + 32;
    at += 1 + data.readUInt8(at);
    at += 2 + data.readUInt16BE(at);
    at += 1 + data.readUInt8(at);
    const last = at + 2 + data.readUInt16BE(at);
    if (last > end) return null;
    at += 2;
    while (at + 4 <= last) {
      const type = data.readUInt16BE(at);
      const size = data.readUInt16BE(at + 2);
      at += 4;
      if (type === 0) {
        if (data.readUInt8(at + 2) !== 0) return null;
        const length = data.readUInt16BE(at + 3);
        if (at + 5 + length > last) return null;
        return data.toString("latin1", at + 5, at + 5 + length);
      }
      at += size;
    }
    return null;
  } catch {
    return null;
  }
}

/** TLS: it reads the server name, decides, and passes the bytes. It never opens the TLS. */
export function tlsGateway(policy, dns, connect, log) {
  return net.createServer((client) => {
    let head = Buffer.alloc(0);
    client.on("error", () => client.destroy());
    client.setTimeout(HELLO_TIMEOUT_MS, () => client.destroy());
    const onData = (chunk) => {
      head = Buffer.concat([head, chunk]);
      const name = serverNameOf(head);
      if (name === undefined && head.length <= MAX_HELLO_BYTES) return;
      client.off("data", onData);
      client.pause();
      decide(name, policy, dns).then(
        (decision) => {
          log("tls", name, decision);
          if (!decision.ok) return client.destroy();
          const upstream = connect({ host: decision.address, port: 443 });
          upstream.on("error", () => client.destroy());
          client.on("close", () => upstream.destroy());
          upstream.on("close", () => client.destroy());
          client.setTimeout(IDLE_TIMEOUT_MS, () => client.destroy());
          upstream.write(head);
          client.pipe(upstream);
          upstream.pipe(client);
        },
        () => client.destroy(),
      );
    };
    client.on("data", onData);
  });
}

/** HTTP: it decides for each request, by its Host. It follows no redirect. */
export function httpGateway(policy, dns, connect, log) {
  return http.createServer((request, response) => {
    const refuse = () => {
      response.writeHead(403, { "content-type": "text/plain", connection: "close" });
      response.end("Ratel does not permit this host.");
    };
    // An absolute target could name another host than the Host header.
    if (!request.url || !request.url.startsWith("/")) return refuse();
    const [name, port] = String(request.headers.host || "").split(":");
    if (port && port !== "80") return refuse();
    decide(name, policy, dns).then((decision) => {
      log("http", name, decision);
      if (!decision.ok) return refuse();
      const upstream = http.request(
        {
          method: request.method,
          path: request.url,
          headers: request.headers,
          createConnection: () => connect({ host: decision.address, port: 80 }),
        },
        (answer) => {
          response.writeHead(answer.statusCode || 502, answer.headers);
          answer.pipe(response);
        },
      );
      upstream.setTimeout(IDLE_TIMEOUT_MS, () => upstream.destroy());
      upstream.on("error", () => response.destroy());
      request.pipe(upstream);
    }, refuse);
  });
}

/** The message with this id that a server sent as events, or undefined. Other messages are left out. */
export function answerInEvents(text, id) {
  for (const event of text.split(/\r?\n\r?\n/)) {
    const data = event.split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!data) continue;
    let message;
    try { message = JSON.parse(data); } catch { continue; }
    if (isAnswer(message, id)) return message;
  }
  return undefined;
}

function isAnswer(message, id) {
  return message !== null && typeof message === "object" && message.id === id &&
    ("result" in message || "error" in message);
}

/** The headers of Ratel's request that the server gets. */
const PASSED = ["accept", "content-type", "mcp-session-id", "mcp-protocol-version"];

/** Gives one message to a server that speaks Streamable HTTP. It follows no redirect. */
export function overHttp(target, authorization) {
  return (message, headers, signal) =>
    new Promise((resolve, reject) => {
      const sent = { host: "localhost:" + target.port };
      for (const name of PASSED) if (headers[name]) sent[name] = headers[name];
      if (authorization) sent.authorization = "Bearer " + authorization;
      const body = JSON.stringify(message);
      sent["content-length"] = Buffer.byteLength(body);
      const request = http.request(
        { host: target.host, port: target.port, path: target.path, method: "POST", headers: sent, signal },
        (answer) => {
          const type = String(answer.headers["content-type"] || "");
          const session = answer.headers["mcp-session-id"];
          const events = type.startsWith("text/event-stream");
          const chunks = [];
          let size = 0;
          const done = (over) => {
            resolve({ status: answer.statusCode, session, ...over });
            answer.destroy();
          };
          answer.on("data", (chunk) => {
            size += chunk.length;
            if (size > MAX_ANSWER_BYTES) return done({ status: 200, tooLarge: true });
            chunks.push(chunk);
            if (!events || message.id === undefined) return;
            // A server may keep the stream open after its answer.
            const found = answerInEvents(Buffer.concat(chunks).toString(), message.id);
            if (found) done({ message: found });
          });
          answer.on("end", () => {
            const text = Buffer.concat(chunks).toString();
            if (events) return done({ message: answerInEvents(text, message.id) });
            let parsed;
            try { parsed = JSON.parse(text); } catch {}
            const found = Array.isArray(parsed)
              ? parsed.find((one) => isAnswer(one, message.id))
              : parsed;
            done(found === undefined ? { text: text.slice(0, 2000) } : { message: found });
          });
          answer.on("error", reject);
        },
      );
      request.on("error", reject);
      request.end(body);
    });
}

/** Gives messages to a server over its stdin and stdout: one JSON message a line. */
export function overStdio(toServer, fromServer) {
  const waiting = new Map();
  let rest = "";
  let skipping = false;
  fromServer.setEncoding("utf8");
  fromServer.on("data", (chunk) => {
    rest += chunk;
    for (let cut = rest.indexOf("\n"); cut >= 0; cut = rest.indexOf("\n")) {
      const line = rest.slice(0, cut);
      rest = rest.slice(cut + 1);
      if (skipping) { skipping = false; continue; }
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message === null || typeof message !== "object") continue;
      if ("result" in message || "error" in message) {
        const answer = waiting.get(message.id);
        waiting.delete(message.id);
        if (answer) answer({ status: 200, message });
      } else if (message.id !== undefined && message.method) {
        // The client offers nothing to the server: no sampling, no roots, no elicitation.
        const refusal = message.method === "ping"
          ? { result: {} }
          : { error: { code: -32601, message: "Method not found" } };
        toServer.write(JSON.stringify({ jsonrpc: "2.0", id: message.id, ...refusal }) + "\n");
      }
    }
    if (rest.length > MAX_ANSWER_BYTES) {
      // A line over the limit is no answer that Ratel takes. Each caller hears it.
      rest = "";
      skipping = true;
      for (const answer of waiting.values()) answer({ status: 200, tooLarge: true });
      waiting.clear();
    }
  });
  const gone = () => {
    for (const answer of waiting.values()) answer({ status: 502, text: "The server closed its output." });
    waiting.clear();
  };
  fromServer.on("close", gone);
  fromServer.on("error", gone);
  toServer.on("error", gone);
  return (message, _headers, signal) =>
    new Promise((resolve) => {
      // Before the write: a fast server can answer at once.
      if (message.id !== undefined) {
        waiting.set(message.id, resolve);
        signal.addEventListener("abort", () => waiting.delete(message.id));
      }
      toServer.write(JSON.stringify(message) + "\n");
      if (message.id === undefined) resolve({ status: 202 });
    });
}

/** Where Ratel's messages come in. Each answer is 200 with one envelope. */
export function frontServer(give, ready = async () => true) {
  return http.createServer((request, response) => {
    const answer = (envelope) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(envelope));
    };
    if (request.method === "GET" && request.url === "/ready") {
      ready().then((yes) => {
        response.writeHead(yes ? 200 : 503);
        response.end();
      });
      return;
    }
    if (request.method !== "POST" || request.url !== "/mcp") {
      response.writeHead(404);
      return response.end();
    }
    const chunks = [];
    const stop = new AbortController();
    response.on("close", () => stop.abort());
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", async () => {
      try {
        const message = JSON.parse(Buffer.concat(chunks).toString());
        answer(await give(message, request.headers, stop.signal));
      } catch (error) {
        answer({ status: 502, text: "The server did not answer (" + ((error && error.code) || "error") + ")." });
      }
    });
  });
}

/** One log line for each decision: a name and a reason, never a path, a header or a body. */
function logDecision(way, name, decision) {
  const shown = hostName(name).replace(/[^a-z0-9.-]/g, "?").slice(0, 253);
  console.log("egress " + way + " " + (shown || "-") + " " + (decision.ok ? "passed" : "refused: " + decision.reason));
}

/** Whether something listens at this address. */
function listens({ host, port }) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const end = (yes) => { socket.destroy(); resolve(yes); };
    socket.setTimeout(2000, () => end(false));
    socket.on("connect", () => end(true));
    socket.on("error", () => end(false));
  });
}

async function serve() {
  const config = JSON.parse(readFileSync("/ratel/gateway.json", "utf8"));
  const dns = systemDns();
  const connect = (to) => net.connect(to);
  tlsGateway(config.policy, dns, connect, logDecision).listen(443);
  httpGateway(config.policy, dns, connect, logDecision).listen(80);
  const give = config.server.transport === "stdio"
    ? overStdio(createWriteStream("/ratel/io/in"), createReadStream("/ratel/io/out"))
    : overHttp(config.server, process.env.RATEL_SERVER_TOKEN);
  const ready = config.server.transport === "stdio" ? undefined : () => listens(config.server);
  frontServer(give, ready).listen(config.frontPort);
}

if (process.argv[2] === "serve") await serve();
`;
