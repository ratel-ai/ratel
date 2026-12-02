import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { tarGz } from "@/lib/views/sandboxes/tests/support";
import { packRepository, tarFiles } from "./pack";

const AGENT = { folder: "agents/support", entryPoint: "agents/support/src/agent.ts" };

const REPOSITORY = tarGz([
  { name: "acme-repo-0abc123/", type: "5" },
  { name: "acme-repo-0abc123/package.json", body: '{"name":"acme"}' },
  { name: "acme-repo-0abc123/.env", body: "OPENAI_API_KEY=sk-live-secret\n" },
  { name: "acme-repo-0abc123/agents/support/src/agent.ts", body: "export const agent = 1;\n" },
  { name: "acme-repo-0abc123/agents/support/certs/server.pem", body: "pem" },
  { name: "acme-repo-0abc123/agents/support/gcp-credentials.json", body: "{}" },
  {
    name: "acme-repo-0abc123/agents/support/notes.txt",
    body: "-----BEGIN RSA PRIVATE KEY-----\nabc\n",
  },
  { name: "acme-repo-0abc123/agents/support/.env.local", body: "ANTHROPIC_API_KEY=sk-ant-x\n" },
  { name: "acme-repo-0abc123/web/app.ts", body: "export {};\n" },
]);

test("a file that matches a secret pattern of the detection is never in the packed repository", async () => {
  const packed = await packRepository(REPOSITORY, AGENT, 200 * 1024 * 1024);
  const names = tarFiles(packed.tarball).map((file) => file.path);
  assert.deepEqual(names, [
    "acme-repo-0abc123/",
    "acme-repo-0abc123/package.json",
    "acme-repo-0abc123/agents/support/src/agent.ts",
    "acme-repo-0abc123/web/app.ts",
  ]);
  const text = Buffer.from(packed.tarball).toString("latin1");
  assert.ok(!text.includes("sk-live-secret"));
  assert.match(packed.notes.join("\n"), /5 files that can hold a secret were not sent/);
  const kept = tarFiles(packed.tarball).find((file) => file.path.endsWith("agent.ts"));
  assert.equal(kept?.body.toString("utf8"), "export const agent = 1;\n");
});

test("the usual credential files of tools and clouds are never in the packed repository, and the log names them", async () => {
  const secrets = [
    ".envrc",
    ".dev.vars",
    ".dev.vars.production",
    ".git-credentials",
    "kubeconfig",
    "deploy/prod.kubeconfig",
    ".kube/config",
    ".docker/config.json",
    "infra/terraform.tfstate",
    "infra/terraform.tfstate.backup",
    "local.env.json",
    ".npmrc",
    ".pypirc",
    ".netrc",
    "keys/id_rsa",
    "keys/id_rsa_old",
    "keys/id_ed25519.pub",
    "tls/server.key",
    "tls/client.p12",
    "tls/client.pfx",
    "tls/ca.pem",
    "credentials.json",
    "service-account-prod.json",
    ".aws/credentials",
    ".ssh/known_hosts",
  ];
  const tarball = tarGz([
    { name: "r-1/agents/support/src/agent.ts", body: "ok" },
    { name: "r-1/agents/support/config.json", body: "{}" },
    ...secrets.map((path) => ({ name: `r-1/${path}`, body: "TOKEN=x\n" })),
  ]);
  const packed = await packRepository(tarball, AGENT, 1024 * 1024);
  assert.deepEqual(
    tarFiles(packed.tarball).map((file) => file.path),
    ["r-1/agents/support/src/agent.ts", "r-1/agents/support/config.json"],
  );
  const log = packed.notes.join("\n");
  assert.match(log, new RegExp(`${secrets.length} files that can hold a secret were not sent`));
  assert.match(log, /\.envrc, \.dev\.vars, \.dev\.vars\.production, \.git-credentials, kubeconfig/);
});

test("over the upload cap, only the folder of the agent and the files of the detection go, and the log says so", async () => {
  const noise = randomBytes(64 * 1024).toString("base64");
  const large = tarGz([
    { name: "r-1/package.json", body: "{}" },
    { name: "r-1/agents/support/src/agent.ts", body: "export const agent = 1;\n" },
    { name: "r-1/agents/support/prompt.md", body: "You help." },
    { name: "r-1/web/big.txt", body: noise },
  ]);
  const cap = large.length - 1;
  const packed = await packRepository(large, AGENT, cap);
  assert.deepEqual(
    tarFiles(packed.tarball).map((file) => file.path),
    ["r-1/package.json", "r-1/agents/support/src/agent.ts", "r-1/agents/support/prompt.md"],
  );
  assert.ok(packed.tarball.byteLength <= cap);
  assert.match(packed.notes.join("\n"), /only the folder of the agent \(agents\/support\)/);
});

test("over the upload cap, an agent at the root of the repository is too large: nothing goes, and the log says why", async () => {
  const noise = randomBytes(64 * 1024).toString("base64");
  const large = tarGz([
    { name: "r-1/", type: "5" },
    { name: "r-1/pyproject.toml", body: "[project]\nname = 'acme'\n" },
    { name: "r-1/main.py", body: "from src.tools import lookup\n" },
    { name: "r-1/src/tools.py", body: "def lookup(): pass\n" },
    { name: "r-1/data/big.txt", body: noise },
  ]);
  const packed = await packRepository(
    large,
    { folder: "", entryPoint: "main.py" },
    large.length - 1,
  );
  assert.equal(packed.tarball.byteLength, 0);
  assert.match(packed.tooLarge ?? "", /agent is at the root of the repository/);
  assert.match(packed.tooLarge ?? "", /nothing was sent to Ratel Cloud/);
  assert.match(packed.notes.join("\n"), /agent is at the root of the repository/);
  assert.doesNotMatch(packed.notes.join("\n"), /only the folder of the agent/);
});

test("under the upload cap, an agent at the root sends the whole repository", async () => {
  const small = tarGz([
    { name: "r-1/main.py", body: "from src.tools import lookup\n" },
    { name: "r-1/src/tools.py", body: "def lookup(): pass\n" },
  ]);
  const packed = await packRepository(small, { folder: "", entryPoint: "main.py" }, 1024 * 1024);
  assert.equal(packed.tooLarge, undefined);
  assert.deepEqual(
    tarFiles(packed.tarball).map((file) => file.path),
    ["r-1/main.py", "r-1/src/tools.py"],
  );
});

test("a pax header for a long path goes with its file, and a secret behind it is dropped with it", async () => {
  const long = `r-1/agents/support/${"deep/".repeat(30)}.env`;
  const pax = paxRecord(`path=${long}`);
  const tarball = tarGz([
    { name: "r-1/PaxHeader", body: pax, type: "x" },
    { name: "r-1/short-name-of-env", body: "SECRET=1\n" },
    { name: "r-1/agents/support/src/agent.ts", body: "ok" },
  ]);
  const packed = await packRepository(tarball, AGENT, 1024 * 1024);
  assert.deepEqual(
    tarFiles(packed.tarball).map((file) => file.path),
    ["r-1/agents/support/src/agent.ts"],
  );
});

test("a tarball that is not a gzip tar is refused", async () => {
  await assert.rejects(packRepository(gzipSync(Buffer.from("nope")), AGENT, 1024), /tar/);
});

/** One pax record: `<length> <key>=<value>\n`, where the length counts itself. */
function paxRecord(field: string): string {
  let length = field.length + 3;
  while (`${length} ${field}\n`.length !== length) length += 1;
  return `${length} ${field}\n`;
}
