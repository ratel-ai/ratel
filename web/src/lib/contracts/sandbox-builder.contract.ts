import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, test } from "node:test";
import { gzipSync } from "node:zlib";
import {
  SANDBOX_BUILD_STATUSES,
  type SandboxBuilderPort,
  type SandboxBuildRequest,
  type SandboxBuildTools,
  type SandboxPushedVersion,
} from "./sandbox-builder";

/** The push key the contract lends: it must never reach the log. */
export const CONTRACT_PUSH_KEY = "rtl_sk_contract-push-key-0123456789abcdef";

export const BUILD_REQUEST: SandboxBuildRequest = {
  buildId: "00000000-0000-4000-8000-0000000000d1",
  projectId: "00000000-0000-4000-8000-0000000000b1",
  organizationId: "00000000-0000-4000-8000-0000000000a1",
  agent: {
    name: "support",
    folder: "agents/support",
    language: "typescript",
    entryPoint: "src/agent.ts",
    framework: "anthropic-sdk",
    model: "claude-sonnet-5-5",
    prompts: [{ name: "SYSTEM", text: "You help with orders." }],
    tools: [{ name: "lookup_order", description: "Reads an order.", schema: null, kind: "tool" }],
  },
  commitSha: "d".repeat(40),
  cases: [
    {
      traceId: "t1",
      input: "Where is order A1?",
      toolCalls: [
        { name: "lookup_order", args: { order_id: "A1" }, result: { status: "shipped" } },
      ],
      output: "It shipped.",
    },
  ],
  limits: { usd: 5, minutes: 25 },
  toolNames: ["lookup_order"],
  ratelApiUrl: "https://ratel.example/api/v1",
};

export type FakeBuildTools = SandboxBuildTools & {
  readonly started: string[];
  readonly deleted: string[];
  readonly commands: string[];
  readonly pushKeys: number;
  /** Each version pushed with `pushVersion`, with the bytes of its body. */
  readonly pushed: Array<SandboxPushedVersion & { bytes: Buffer }>;
};

/**
 * The tools a build is lent, in memory: each command ends with 0 and prints nothing. With
 * `vmStarts: false` no VM starts. `pushVersion` keeps the version when its body has the size and
 * the SHA-256 it names, and refuses it otherwise.
 */
export function fakeBuildTools(options: { vmStarts?: boolean } = {}): FakeBuildTools {
  const started: string[] = [];
  const deleted: string[] = [];
  const commands: string[] = [];
  const pushed: FakeBuildTools["pushed"] = [];
  let pushKeys = 0;
  return {
    started,
    deleted,
    commands,
    pushed,
    get pushKeys() {
      return pushKeys;
    },
    readRepository: async () => emptyTarball(),
    vm: {
      async start() {
        if (options.vmStarts === false) throw new Error("no VM can start");
        const vmRef = `vm-${started.length + 1}`;
        started.push(vmRef);
        return { vmRef };
      },
      async writeFile() {},
      async exec(_vmRef, request) {
        commands.push(request.command);
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false };
      },
      async delete(vmRef) {
        deleted.push(vmRef);
      },
    },
    async pushKey() {
      pushKeys += 1;
      return CONTRACT_PUSH_KEY;
    },
    async pushVersion(version) {
      const chunks: Uint8Array[] = [];
      for await (const chunk of version.body) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      if (bytes.length !== version.bundle.bytes || sha256 !== version.bundle.sha256) {
        throw new Error("The pushed tarball does not match its SHA-256 and size.");
      }
      pushed.push({ ...version, bytes });
      return { versionId: `version-${pushed.length}` };
    },
  };
}

/**
 * What every adapter of the sandbox builder must do, on the tools of {@link fakeBuildTools}.
 * Imported by the test of each adapter, which gives an adapter whose model answers (a fake client
 * is enough).
 */
export function sandboxBuilderContract(
  label: string,
  make: () => SandboxBuilderPort | Promise<SandboxBuilderPort>,
  options: { timeoutMs?: number } = {},
): void {
  describe(`sandbox builder contract: ${label}`, { timeout: options.timeoutMs }, () => {
    test("it ends with a known status, a log, a spend and notes of the agent's tools only", async () => {
      const builder = await make();
      const result = await builder.build(BUILD_REQUEST, fakeBuildTools());
      assert.ok(SANDBOX_BUILD_STATUSES.includes(result.status), result.status);
      assert.equal(typeof result.log, "string");
      assert.ok(Number.isFinite(result.spendUsd) && result.spendUsd >= 0, String(result.spendUsd));
      for (const note of result.toolNotes) {
        assert.ok(BUILD_REQUEST.toolNames.includes(note.name), note.name);
        assert.ok(["code", "recorded", "generated"].includes(note.source), note.source);
      }
    });

    test("each VM it starts is deleted when it returns", async () => {
      const builder = await make();
      const tools = fakeBuildTools();
      await builder.build(BUILD_REQUEST, tools);
      assert.deepEqual([...tools.deleted].sort(), [...tools.started].sort());
    });

    test("the push key never reaches its log or a command line", async () => {
      const builder = await make();
      const tools = fakeBuildTools();
      const result = await builder.build(BUILD_REQUEST, tools);
      assert.ok(!result.log.includes(CONTRACT_PUSH_KEY));
      assert.ok(!tools.commands.some((command) => command.includes(CONTRACT_PUSH_KEY)));
    });

    test("a VM that does not start ends the build failed: it does not throw", async () => {
      const builder = await make();
      const result = await builder.build(BUILD_REQUEST, fakeBuildTools({ vmStarts: false }));
      // A builder that uses no VM does not depend on one.
      if (builder.uses?.vm === false) assert.ok(SANDBOX_BUILD_STATUSES.includes(result.status));
      else assert.equal(result.status, "failed");
    });

    test("it never asks for a tool that it says it does not use", async () => {
      const builder = await make();
      const tools = fakeBuildTools();
      const result = await builder.build(BUILD_REQUEST, tools);
      if (builder.uses?.vm === false) assert.deepEqual(tools.started, []);
      if (builder.uses?.pushKey === false) {
        assert.equal(tools.pushKeys, 0);
        // With no key, a build that succeeds pushed its version in the process of the core.
        if (result.status === "succeeded") assert.equal(tools.pushed.length, 1);
      }
    });
  });
}

/** A gzip tar with one folder and no file, as GitHub's tarball of an empty repository. */
export function emptyTarball(): Uint8Array {
  const header = Buffer.alloc(512);
  header.write("repo-0000000/", 0);
  header.write("0000755\0", 100);
  header.write("0000000\0", 108);
  header.write("0000000\0", 116);
  header.write("00000000000\0", 124);
  header.write("00000000000\0", 136);
  header.write("        ", 148);
  header.write("5", 156);
  header.write("ustar\0", 257);
  header.write("00", 263);
  let sum = 0;
  for (const byte of header) sum += byte;
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148);
  return gzipSync(Buffer.concat([header, Buffer.alloc(1024)]));
}
