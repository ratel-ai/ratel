import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { promisify } from "node:util";
import { TEST_TRACE_ATTRIBUTE } from "@/lib/console/onboarding/test-trace";
import { connectedBody } from "./handlers";
import { renderInitScript, testTraceTemplate } from "./init-script";

/**
 * Runs the served script with the system's sh and curl against a local server that answers as the
 * claim route and the traces route do, and checks every byte it writes to stdout and stderr: the
 * key may only ever be in .env.
 */

const run = promisify(execFile);
const KEY = "rtl_pub_Zx9SECRETkeyMaterial_0123456789abcd";
const CODE = "RC-7K2M9QXA";
const PROJECT = { id: "11111111-1111-4111-8111-111111111111", name: "Shop", organizationId: "o" };

type Seen = { claims: Record<string, unknown>[]; traces: { auth: string; body: string }[] };
let server: Server;
let origin: string;
let seen: Seen;
let claimStatus = 200;
let tracesStatus = 200;

async function readAll(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function serve(req: IncomingMessage, res: ServerResponse) {
  const body = await readAll(req);
  if (req.method === "GET" && req.url === "/init.sh") {
    res.writeHead(200, { "content-type": "text/x-shellscript" }).end(renderInitScript(origin));
    return;
  }
  if (req.method === "POST" && req.url === "/api/v1/connect/claim") {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    seen.claims.push(parsed);
    if (claimStatus !== 200 || parsed.code !== CODE) {
      const status = claimStatus !== 200 ? claimStatus : 410;
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Not this time." }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(connectedBody(origin, KEY, PROJECT)));
    return;
  }
  if (req.method === "POST" && req.url === "/v1/traces") {
    seen.traces.push({ auth: String(req.headers.authorization), body });
    res.writeHead(tracesStatus, { "content-type": "application/json" }).end("{}");
    return;
  }
  res.writeHead(404).end();
}

before(async () => {
  server = createServer((req, res) => void serve(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  seen = { claims: [], traces: [] };
  claimStatus = 200;
  tracesStatus = 200;
});

function workdir(): string {
  return mkdtempSync(join(tmpdir(), "ratel-init-"));
}

/** `curl -fsSL <origin>/init.sh | sh -s -- <code>`, as a person or an agent runs it. */
async function initSh(cwd: string, code: string, shell = "sh") {
  try {
    const { stdout, stderr } = await run(
      "sh",
      ["-c", `curl -fsSL "$ORIGIN/init.sh" | ${shell} -s -- "$CODE"`],
      {
        cwd,
        env: {
          PATH: process.env.PATH ?? "",
          HOME: cwd,
          ORIGIN: origin,
          CODE: code,
          NODE_ENV: "test",
        },
      },
    );
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code: number; stdout: string; stderr: string };
    return { code: e.code, stdout: e.stdout, stderr: e.stderr };
  }
}

function assertNoKey(output: { stdout: string; stderr: string }) {
  for (const text of [output.stdout, output.stderr]) {
    assert.ok(!text.includes(KEY), `the key leaked:\n${text}`);
    assert.ok(!text.includes(KEY.slice(8, 30)), `part of the key leaked:\n${text}`);
  }
}

/** The system's sh, and dash (Debian's sh, stricter) where it is installed. */
const SHELLS = ["sh", ...(existsSync("/bin/dash") ? ["/bin/dash"] : [])];

for (const shell of SHELLS)
  test(`the script claims, writes .env and .gitignore, sends the test trace and prints only its link (${shell})`, async () => {
    seen = { claims: [], traces: [] };
    const dir = workdir();
    try {
      const result = await initSh(dir, CODE.toLowerCase(), shell);
      assertNoKey(result);
      assert.equal(result.code, 0, result.stderr);

      const link = result.stdout.trim();
      const match = new RegExp(`^${origin}/project/${PROJECT.id}/traces/([0-9a-f]{32})$`).exec(
        link,
      );
      assert.ok(match, `stdout is the trace link: ${result.stdout}`);
      assert.equal(result.stdout.split("\n").filter(Boolean).length, 1);

      assert.equal(
        readFileSync(join(dir, ".env"), "utf8"),
        `RATEL_API_KEY=${KEY}\nRATEL_TRACES_URL=${origin}/v1/traces\n`,
      );
      assert.equal(readFileSync(join(dir, ".gitignore"), "utf8"), ".env\n");

      assert.equal(seen.claims.length, 1);
      assert.equal(seen.claims[0]?.code, CODE);
      assert.equal(typeof seen.claims[0]?.host, "string");
      assert.equal(seen.traces.length, 1);
      assert.equal(seen.traces[0]?.auth, `Bearer ${KEY}`);
      const span = JSON.parse(seen.traces[0]?.body ?? "{}").resourceSpans[0].scopeSpans[0].spans[0];
      assert.equal(span.traceId, match?.[1]);
      assert.match(span.spanId, /^[0-9a-f]{16}$/);
      assert.match(span.startTimeUnixNano, /^\d{19}$/);
      assert.ok(BigInt(span.endTimeUnixNano) > BigInt(span.startTimeUnixNano));
      assert.ok(span.attributes.some((a: { key: string }) => a.key === TEST_TRACE_ATTRIBUTE));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

test("an existing .env keeps its other lines, loses its old Ratel key, and an ignored one stays ignored", async () => {
  const dir = workdir();
  try {
    writeFileSync(
      join(dir, ".env"),
      "DATABASE_URL=postgres://x\nRATEL_API_KEY=rtl_pub_old\nDEBUG=1",
    );
    writeFileSync(join(dir, ".gitignore"), "node_modules\n.env");
    const result = await initSh(dir, CODE);
    assertNoKey(result);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(
      readFileSync(join(dir, ".env"), "utf8"),
      `DATABASE_URL=postgres://x\nDEBUG=1\nRATEL_API_KEY=${KEY}\nRATEL_TRACES_URL=${origin}/v1/traces\n`,
    );
    assert.equal(readFileSync(join(dir, ".gitignore"), "utf8"), "node_modules\n.env");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a .env that cannot be written fails before the code is spent", async () => {
  const dir = workdir();
  try {
    writeFileSync(join(dir, ".env"), "A=1\n");
    chmodSync(join(dir, ".env"), 0o400);
    const result = await initSh(dir, CODE);
    assertNoKey(result);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /cannot write \.env/);
    assert.equal(seen.claims.length, 0, "nothing claimed");
  } finally {
    chmodSync(join(dir, ".env"), 0o600);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a refused claim says why, without a key, and writes nothing", async () => {
  for (const [status, said] of [
    [410, /used or has expired/],
    [429, /too many attempts/],
    [404, /not enabled/],
    [403, /refused a new key: Not this time\./],
  ] as const) {
    const dir = workdir();
    try {
      claimStatus = status;
      const result = await initSh(dir, CODE);
      assertNoKey(result);
      assert.notEqual(result.code, 0);
      assert.match(result.stderr, said);
      assert.equal(result.stdout, "");
      assert.throws(() => readFileSync(join(dir, ".env")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const dir = workdir();
  try {
    const malformed = await initSh(dir, "hello");
    assert.notEqual(malformed.code, 0);
    assert.match(malformed.stderr, /not a connect code/);
    assert.equal(seen.claims.length, 4);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a refused test trace fails, with the key in .env and nowhere in the output", async () => {
  const dir = workdir();
  try {
    tracesStatus = 401;
    const result = await initSh(dir, CODE);
    assertNoKey(result);
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /test trace was refused .*401/);
    assert.match(readFileSync(join(dir, ".env"), "utf8"), new RegExp(`RATEL_API_KEY=${KEY}`));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the span template is the console test trace's, with placeholders the script fills", () => {
  const template = testTraceTemplate();
  for (const placeholder of ["__TRACE_ID__", "__SPAN_ID__", "__START_NS__", "__END_NS__"]) {
    assert.ok(template.includes(placeholder), placeholder);
  }
  assert.ok(!template.includes("'"), "fits in a single-quoted sh string");
  const span = JSON.parse(template).resourceSpans[0].scopeSpans[0].spans[0];
  assert.equal(span.name, "chat test-model");
});
