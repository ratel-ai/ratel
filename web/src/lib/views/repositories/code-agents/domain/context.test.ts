import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { PYTHON_REPO, TYPESCRIPT_REPO, treeFiles } from "../fixtures";
import type { Candidate } from "./candidates";
import { CONTEXT_LIMITS, contextPaths, packContext } from "./context";
import { parseFacts } from "./facts";
import { type CodeAgentFields, planDetection } from "./merge";
import { isSecretPath } from "./paths";

const PYTHON: Candidate = {
  folder: "",
  language: "python",
  framework: "openai-agents",
  entryPoint: "support/main.py",
  manifestPath: "pyproject.toml",
  dockerfilePath: "Dockerfile",
  configPath: "ratel.yaml",
};

describe("contextPaths", () => {
  test("puts the entry point, manifest, Dockerfile and ratel.yaml first and no secret", () => {
    const paths = contextPaths(PYTHON, treeFiles(PYTHON_REPO));
    assert.deepEqual(paths.slice(0, 4), [
      "support/main.py",
      "pyproject.toml",
      "Dockerfile",
      "ratel.yaml",
    ]);
    assert.ok(paths.includes("support/prompts.py"));
    assert.ok(!paths.includes(".env"));
    assert.ok(!paths.some((path) => path.startsWith(".venv/") || path.startsWith("tests/")));
  });

  test("leaves out lock files, dependencies and .env variants", () => {
    const ts: Candidate = { ...PYTHON, language: "typescript", entryPoint: "src/agent.ts" };
    const paths = contextPaths(ts, treeFiles(TYPESCRIPT_REPO));
    assert.ok(!paths.includes("pnpm-lock.yaml"));
    assert.ok(!paths.includes(".env.local"));
    assert.ok(!paths.some((path) => path.startsWith("node_modules/")));
  });

  test("names at most 40 files", () => {
    const many = Object.fromEntries(
      Array.from({ length: 80 }, (_, i) => [`tools/t${i}.py`, "x = 1\n"]),
    );
    assert.equal(contextPaths(PYTHON, treeFiles({ ...PYTHON_REPO, ...many })).length, 40);
  });
});

describe("packContext", () => {
  test("keeps to 200 KiB and drops a secret file even when it is asked for", () => {
    const big = "x".repeat(150 * 1024);
    const packed = packContext([
      { path: "main.py", content: "print(1)\n" },
      { path: ".env", content: "KEY=1\n" },
      { path: "a.py", content: big },
      { path: "b.py", content: big },
      { path: "c.py", content: "print(2)\n" },
    ]);
    assert.deepEqual(
      packed.map((file) => file.path),
      ["main.py", "a.py", "c.py"],
    );
    const bytes = packed.reduce((sum, file) => sum + Buffer.byteLength(file.content), 0);
    assert.ok(bytes <= CONTEXT_LIMITS.bytes);
  });
});

describe("secret files", () => {
  test("a config file named for a secret, or holding a private key, is never sent", () => {
    const names = [
      "gcp-credentials.json",
      "client_secret_123.apps.json",
      "token.json",
      "app-firebase-adminsdk-x1.json",
      "config/api_key.yaml",
    ];
    for (const path of names) assert.ok(isSecretPath(path), path);
    // A source file about tokens is code, not a secret.
    assert.ok(!isSecretPath("src/tokenizer.py"));
    assert.ok(!isSecretPath("src/auth.ts"));
    const packed = packContext([
      { path: "main.py", content: "print(1)\n" },
      { path: "settings.json", content: '{"type": "service_account", "private_key": "x"}' },
      { path: "deploy/key.txt", content: "-----BEGIN RSA PRIVATE KEY-----\nabc\n" },
    ]);
    assert.deepEqual(
      packed.map((file) => file.path),
      ["main.py"],
    );
  });
});

describe("parseFacts", () => {
  test("keeps what fits the schema and drops the rest", () => {
    const facts = parseFacts({
      name: " Support ",
      model: "gpt-5.1",
      prompts: [{ name: "system", text: "Help." }, { name: "empty", text: "" }, "nope"],
      tools: [
        { name: "refund_order", description: "Refund.", schema: '{"type":"object"}', kind: "tool" },
        { name: "docs", description: null, schema: '{"url":"https://x/mcp"}', kind: "mcp" },
        { name: "", kind: "tool" },
        { name: "odd", schema: "not json", kind: "weird" },
      ],
    });
    assert.deepEqual(facts, {
      name: "Support",
      model: "gpt-5.1",
      prompts: [{ name: "system", text: "Help." }],
      tools: [
        { name: "refund_order", description: "Refund.", schema: { type: "object" }, kind: "tool" },
        { name: "docs", description: null, schema: { url: "https://x/mcp" }, kind: "mcp" },
        { name: "odd", description: null, schema: null, kind: "tool" },
      ],
    });
  });

  test("an answer that is not an object gives empty facts", () => {
    assert.deepEqual(parseFacts("nope"), { name: null, model: null, prompts: [], tools: [] });
  });
});

describe("planDetection", () => {
  const fields: CodeAgentFields = {
    name: "Support",
    entryPoint: "main.py",
    framework: "openai-agents",
    model: "gpt-5.1",
    prompts: [],
    tools: [],
    dockerfilePath: null,
    configPath: null,
  };

  test("a fixed field stays and an agent no longer found is missing", () => {
    const plan = planDetection(
      [
        { id: "a", folder: "", language: "python", manual: { model: "gpt-5-mini" } },
        { id: "b", folder: "old", language: "python", manual: {} },
      ],
      [{ folder: "", language: "python", status: "detected", fields }],
    );
    assert.deepEqual(plan.missing, ["b"]);
    assert.equal(plan.save[0].fields.model, "gpt-5-mini");
    assert.equal(plan.save[0].fields.name, "Support");
    assert.deepEqual(plan.save[0].manual, { model: "gpt-5-mini" });
  });

  test("a fixed null stays null", () => {
    const plan = planDetection(
      [{ id: "a", folder: "", language: "python", manual: { dockerfilePath: null } }],
      [
        {
          folder: "",
          language: "python",
          status: "detected",
          fields: { ...fields, dockerfilePath: "Dockerfile" },
        },
      ],
    );
    assert.equal(plan.save[0].fields.dockerfilePath, null);
  });
});
