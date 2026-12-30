import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { createLocalDockerProvider } from "../../sandboxes/adapters/local-docker-provider";
import { GATEWAY_BASE, GATEWAY_IMAGE } from "../../sandboxes/domain/server-image";
import type { SandboxProvider } from "../../sandboxes/ports/sandbox-provider";
import { DOCKER_SKIP, dockerAnswers, tarGz } from "../../sandboxes/tests/support";
import { attachVmSession, type VmSession } from "../../sandboxes/vm-session";
import { profileSchema } from "../domain/profile";
import { connectServer, type ServerClient } from "../server/client";
import { redactionOf } from "../server/redaction";
import { type EgressPolicy, ServerNotReady, withServer } from "../server/server-container";
import { SAMPLE_DOCKERFILE, SAMPLE_SERVER } from "./sample-server";

/**
 * A real server container with its gateway, in a VM of the local Docker provider. That provider
 * applies no network policy, so what stops the container here is the gateway and the internal
 * network alone. The refusals need no internet: the containers have none to give.
 */
const ID = randomUUID().slice(0, 8);
const IMAGE = `ratel-mcp-sample:${ID}`;
const SECRET = "s3cret-value-of-the-profile";
const CLOSED: EgressPolicy = { allow: [], refused: [], refusedAddresses: [] };
const HTTP = profileSchema.parse({ transport: "http" });
const text = async (client: ServerClient, name: string, args: Record<string, unknown> = {}) =>
  (await client.call(name, args)).text;

describe("a server container", {
  skip: dockerAnswers() ? false : DOCKER_SKIP,
  timeout: 300_000,
}, () => {
  let provider: SandboxProvider;
  let vm: VmSession;

  before(async () => {
    const context = tarGz([
      { name: "Dockerfile", body: SAMPLE_DOCKERFILE },
      { name: "server.mjs", body: SAMPLE_SERVER },
    ]);
    docker(["build", "--quiet", "--tag", IMAGE, "-"], context);
    docker(["pull", "--quiet", GATEWAY_BASE]);
    docker(["tag", GATEWAY_BASE, GATEWAY_IMAGE]);
    provider = createLocalDockerProvider({ deploymentId: `mcp-${ID}` });
    const { vmRef } = await provider.startVm({
      projectId: randomUUID(),
      purpose: "run",
      ttlS: 600,
      labels: {},
      network: { inbound: "closed", outbound: { mode: "deny" } },
      keepSnapshots: false,
    });
    vm = attachVmSession(provider, vmRef);
    const images = docker(["save", IMAGE, GATEWAY_IMAGE]);
    await vm.writeFile({ path: "/tmp/images.tar", body: images, size: images.length });
    const loaded = await vm.exec({ command: "docker load -i /tmp/images.tar", timeoutS: 120 });
    assert.equal(loaded.exitCode, 0, loaded.stderr);
  });

  after(async () => {
    await vm?.delete();
    spawnSync("docker", ["image", "rm", "-f", IMAGE]);
  });

  const using = <T>(
    over: Partial<Parameters<typeof withServer>[1]>,
    work: (client: ServerClient) => Promise<T>,
  ) => {
    const input = {
      runId: randomUUID(),
      tag: IMAGE,
      profile: HTTP,
      secrets: {},
      egress: CLOSED,
      ...over,
    };
    return withServer(vm, input, async (server) => {
      const client = await connectServer(vm, server, redactionOf(Object.values(input.secrets)));
      try {
        return await work(client);
      } finally {
        await client.close();
      }
    });
  };

  const left = async () =>
    (
      await vm.exec({
        command:
          "docker ps -aq; docker network ls -q --filter name=mcp-net; ls -d /tmp/ratel-mcp-* 2>/dev/null; true",
        timeoutS: 30,
      })
    ).stdout.trim();

  test("lists the tools and calls them, and leaves nothing behind", async () => {
    const { result, logs, cleaned } = await using({}, async (client) => ({
      tools: await client.tools(),
      found: await client.call("get_order", { id: "A200" }),
      missing: await client.call("get_order", { id: "Z" }),
      unknown: await client.call("nope", {}),
    }));
    assert.deepEqual(
      result.tools.filter(({ readOnly }) => !readOnly).map(({ name }) => name),
      ["refund_order"],
    );
    assert.deepEqual(result.found.structured, { id: "A200", status: "late", total: 80 });
    assert.deepEqual([result.missing.isError, result.missing.text], [true, "There is no order Z."]);
    assert.match(result.unknown.error ?? "", /Unknown tool nope/);
    assert.match(logs, /orders server started/);
    assert.equal(cleaned, true);
    assert.equal(await left(), "");
  });

  test("a server that uses only stdio answers through the bridge", async () => {
    const profile = profileSchema.parse({
      transport: "stdio",
      command: ["node", "server.mjs", "--stdio"],
    });
    const { result, logs } = await using({ profile }, async (client) => {
      const calls = ["A100", "A200", "A100"].map((id) => client.call("get_order", { id }));
      return (await Promise.all(calls)).map(({ structured }) => (structured as { id: string }).id);
    });
    assert.deepEqual(result, ["A100", "A200", "A100"]);
    assert.match(logs, /orders server started/);
    assert.equal(await left(), "");
  });

  test("two runs at once share no state and no network", async () => {
    const profile = profileSchema.parse({ transport: "http", disposableData: true });
    const [one, two] = await Promise.all([
      using({ profile }, async (client) => {
        await client.call("refund_order", { id: "A100" });
        return text(client, "get_order", { id: "A100" });
      }),
      using({ profile }, async (client) => {
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        return text(client, "get_order", { id: "A100" });
      }),
    ]);
    assert.match(one.result, /refunded/);
    assert.match(two.result, /shipped/);
  });

  test("with no permitted host, no way out is open", async () => {
    const { result } = await using({}, async (client) => ({
      name: await text(client, "fetch_url", { url: "https://example.com/" }),
      address: await text(client, "dial", { host: "1.1.1.1", port: 443 }),
      plain: await text(client, "fetch_url", { url: "http://93.184.215.14/" }),
      metadata: await text(client, "dial", { host: "169.254.169.254", port: 80 }),
      dns: await text(client, "dial", { host: "8.8.8.8", port: 53 }),
      hostDocker: await text(client, "fetch_url", { url: "http://host.docker.internal:3000/" }),
    }));
    for (const [way, answer] of Object.entries(result)) assert.match(answer, /^blocked/, way);
  });

  test("the server reaches no service of the VM", async () => {
    // A service on each address of the VM, as an agent of a provider could be.
    const service = `docker run -d --rm --name vm-service --network host ${GATEWAY_IMAGE} node -e 'require("net").createServer((s)=>s.end("hi")).listen(7777,"0.0.0.0")'`;
    assert.equal((await vm.exec({ command: service, timeoutS: 30 })).exitCode, 0);
    try {
      const { result } = await using({}, async (client) => {
        const addresses = await vm.exec({
          command: "ip -4 -o addr show | awk '{print $4}' | cut -d/ -f1",
          timeoutS: 30,
        });
        // The first address of the network is the one that Docker gives the VM.
        const route = await vm.exec({
          command: `docker network ls -q --filter name=mcp-net | xargs docker network inspect -f '{{range .IPAM.Config}}{{.Gateway}} {{.Subnet}}{{end}}'`,
          timeoutS: 30,
        });
        const [gateway = "", subnet = ""] = route.stdout.trim().split(" ");
        const first = gateway || subnet.replace(/\.0\/\d+$/, ".1");
        const hosts = [...addresses.stdout.trim().split("\n"), first].filter(
          (host) => !host.startsWith("127."),
        );
        assert.ok(hosts.length >= 2, hosts.join());
        return Promise.all(hosts.map((host) => text(client, "dial", { host, port: 7777 })));
      });
      for (const answer of result) assert.match(answer, /^blocked/);
    } finally {
      await vm.exec({ command: "docker rm -f vm-service", timeoutS: 30 });
    }
  });

  test("a refused host, its alias and a name with a private address stay closed", async () => {
    // `www.github.com` is an alias (CNAME) of `github.com`. `localtest.me` is 127.0.0.1.
    const egress = {
      allow: ["github.com", "www.github.com", "localtest.me"],
      // Production can show thousands of hosts.
      refused: ["github.com", ...Array.from({ length: 5_000 }, (_, n) => `h${n}.prod.invalid`)],
      refusedAddresses: [],
    };
    const { result, logs } = await using({ egress }, async (client) => ({
      refused: await text(client, "fetch_url", { url: "https://github.com/" }),
      alias: await text(client, "fetch_url", { url: "https://www.github.com/" }),
      plain: await text(client, "fetch_url", { url: "http://www.github.com/" }),
      private: await text(client, "fetch_url", { url: "https://localtest.me/" }),
    }));
    assert.match(result.refused, /^blocked/);
    assert.match(result.alias, /^blocked/);
    // The gateway answers a plain request itself: 403, and no request left.
    assert.match(result.plain, /"status":403/);
    assert.match(result.private, /^blocked/);
    assert.match(logs, /egress tls github\.com refused: a refused host/);
    assert.doesNotMatch(logs, /passed/);
  });

  test("only the secrets of the profile are in the container, and no result shows them", async () => {
    const profile = profileSchema.parse({
      transport: "http",
      env: { REGION: "eu" },
      secretNames: ["API_TOKEN"],
      tokenSecret: "API_TOKEN",
    });
    const secrets = { API_TOKEN: SECRET };
    const { result, logs } = await using({ profile, secrets }, (client) =>
      text(client, "environment"),
    );
    const names = Object.keys(JSON.parse(result)).filter(
      (name) =>
        !["PATH", "HOSTNAME", "NODE_VERSION", "YARN_VERSION", "HOME", "PWD", "SHLVL"].includes(
          name,
        ),
    );
    assert.deepEqual(names.sort(), ["API_TOKEN", "PORT", "REGION"]);
    assert.equal(JSON.parse(result).API_TOKEN, "[redacted]");
    assert.doesNotMatch(logs, new RegExp(SECRET));
  });

  test("the seed runs before the first call, and a failed one stops the run", async () => {
    const seed = `echo '{"S1":{"id":"S1","status":"seeded","total":1}}' > /tmp/orders.json`;
    const seeded = profileSchema.parse({ transport: "http", seedCommand: seed });
    const { result } = await using({ profile: seeded }, (client) =>
      text(client, "get_order", { id: "S1" }),
    );
    assert.match(result, /seeded/);
    const broken = profileSchema.parse({ transport: "http", seedCommand: "echo no table; exit 3" });
    await assert.rejects(
      using({ profile: broken }, async () => null),
      (error) => error instanceof ServerNotReady && /no table/.test(error.message),
    );
    assert.equal(await left(), "");
  });

  test("a server that stops says so, with its logs", async () => {
    const profile = profileSchema.parse({
      transport: "http",
      command: [
        "node",
        "-e",
        "console.error('no database'); console.log('wrong port'); process.exit(1)",
      ],
    });
    await assert.rejects(
      using({ profile }, async () => null),
      (error) =>
        error instanceof ServerNotReady &&
        /stopped before/.test(error.message) &&
        /no database/.test(error.logs) &&
        /wrong port/.test(error.logs),
    );
  });
});

function docker(args: string[], input?: Buffer): Buffer {
  const ran = spawnSync("docker", args, { input, maxBuffer: 1024 ** 3, timeout: 180_000 });
  assert.equal(ran.status, 0, `docker ${args[0]}: ${ran.stderr}`);
  return ran.stdout;
}
