import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { MONOREPO, PYTHON_REPO, TYPESCRIPT_REPO, treeFiles } from "../fixtures";
import { filesToScan, findCandidates } from "./candidates";
import { importedFrameworks } from "./frameworks";

/** The static rules on a repository's files, with every file it asks for read from them. */
function detect(files: Readonly<Record<string, string>>) {
  const tree = treeFiles(files);
  const contents = new Map(filesToScan(tree).map((path) => [path, files[path] ?? ""]));
  return findCandidates(tree, contents);
}

describe("findCandidates", () => {
  test("finds the Python agent of a repository, its entry point, Dockerfile and ratel.yaml", () => {
    assert.deepEqual(detect(PYTHON_REPO), [
      {
        folder: "",
        language: "python",
        framework: "openai-agents",
        entryPoint: "support/main.py",
        manifestPath: "pyproject.toml",
        dockerfilePath: "Dockerfile",
        configPath: "ratel.yaml",
      },
    ]);
  });

  test("finds the TypeScript agent and the Dockerfile nearest to its folder", () => {
    assert.deepEqual(detect(TYPESCRIPT_REPO), [
      {
        folder: "",
        language: "typescript",
        framework: "vercel-ai",
        entryPoint: "src/agent.ts",
        manifestPath: "package.json",
        dockerfilePath: "Dockerfile",
        configPath: null,
      },
    ]);
  });

  test("finds one agent per folder in a monorepo", () => {
    const found = detect(MONOREPO).map((c) => [c.folder, c.language, c.framework, c.entryPoint]);
    assert.deepEqual(found, [
      ["agents/research", "typescript", "vercel-ai", "agents/research/src/agent.ts"],
      ["agents/support", "python", "openai-agents", "agents/support/support/main.py"],
    ]);
  });

  test("finds an agent that serves itself with Ratel's serve(), with no model SDK", () => {
    const found = detect({
      "agents/support/requirements.txt": "ratel-ai>=0.15\n",
      "agents/support/Dockerfile": 'FROM python:3.13-slim\nCMD ["python", "agent.py"]\n',
      "agents/support/agent.py": "import tools\nfrom ratel_ai.serve import RunArgs, serve, tool\n",
      "agents/support/tools.py": "ORDERS = {}\n",
    });
    assert.deepEqual(
      found.map((c) => [c.folder, c.language, c.framework, c.entryPoint, c.dockerfilePath]),
      [
        [
          "agents/support",
          "python",
          "ratel-serve",
          "agents/support/agent.py",
          "agents/support/Dockerfile",
        ],
      ],
    );
  });

  test("a project whose sources import no framework holds no agent", () => {
    assert.deepEqual(
      detect({ "package.json": "{}", "src/index.ts": 'import express from "express";\n' }),
      [],
    );
  });

  test("never reads a secret file, a dependency, a build output or a test", () => {
    const scanned = filesToScan(treeFiles({ ...PYTHON_REPO, ...TYPESCRIPT_REPO }));
    for (const path of scanned) {
      assert.doesNotMatch(path, /(^|\/)\.env|node_modules|\.venv|\.test\.ts$|^tests\//, path);
    }
    assert.ok(scanned.includes("support/main.py"));
    assert.ok(scanned.includes("src/agent.ts"));
  });

  test("reads no file over the size cap", () => {
    const tree = [
      { path: "package.json", size: 10 },
      { path: "src/big.ts", size: 10_000_000 },
    ];
    assert.deepEqual(filesToScan(tree), ["package.json"]);
  });

  test("finds an agent deep in a large repository: agent-like paths are read first", () => {
    // Like a desktop app with 1,000 shallow sources and its agent 4 folders down.
    const files: Record<string, string> = {
      "package.json": '{"dependencies":{"@anthropic-ai/claude-agent-sdk":"^0.3.0"}}',
    };
    for (let i = 0; i < 1000; i++) files[`src/ui/view-${i}.ts`] = "export const x = 1;\n";
    files["src/index.ts"] = "export {};\n";
    files["src/agent/runtime/claude/btw.ts"] =
      'import { query } from "@anthropic-ai/claude-agent-sdk";\n';
    files["src/agent/runtime/claude/runner.ts"] =
      'import { query } from "@anthropic-ai/claude-agent-sdk";\n';

    const scanned = filesToScan(treeFiles(files));
    assert.ok(scanned.includes("src/agent/runtime/claude/runner.ts"));
    assert.ok(
      scanned.includes("src/agent/runtime/claude/btw.ts"),
      "no entry-like name: ranked by path",
    );
    assert.deepEqual(
      detect(files).map(({ framework, entryPoint }) => ({ framework, entryPoint })),
      [{ framework: "claude-agent-sdk", entryPoint: "src/agent/runtime/claude/runner.ts" }],
    );
  });
});

describe("importedFrameworks", () => {
  test("an agent framework wins over the SDK beside it", () => {
    const source =
      "from langchain_core.tools import tool\nfrom langgraph.graph import StateGraph\n";
    assert.deepEqual(importedFrameworks("python", source), ["langgraph", "langchain"]);
  });

  test("a local module named agents is not the OpenAI Agents SDK", () => {
    assert.deepEqual(importedFrameworks("python", "from agents import helpers\n"), []);
  });

  test("reads ESM, CommonJS and dynamic imports", () => {
    assert.deepEqual(
      importedFrameworks("typescript", 'const { Agent } = require("@mastra/core/agent");\n'),
      ["mastra"],
    );
    assert.deepEqual(
      importedFrameworks(
        "typescript",
        'const sdk = await import("@anthropic-ai/claude-agent-sdk");',
      ),
      ["claude-agent-sdk"],
    );
    assert.deepEqual(importedFrameworks("typescript", 'import { x } from "aim";\n'), []);
  });

  test("knows CrewAI, Pydantic AI and the Anthropic SDK", () => {
    assert.deepEqual(importedFrameworks("python", "from crewai import Agent\n"), ["crewai"]);
    assert.deepEqual(importedFrameworks("python", "from pydantic_ai import Agent\n"), [
      "pydantic-ai",
    ]);
    assert.deepEqual(importedFrameworks("python", "import anthropic\n"), ["anthropic"]);
  });

  test("Ratel's serve() counts only when no agent framework or model SDK is imported", () => {
    assert.deepEqual(importedFrameworks("python", "from ratel_ai.serve import serve\n"), [
      "ratel-serve",
    ]);
    assert.deepEqual(
      importedFrameworks("typescript", 'import { serve } from "@ratel-ai/sdk/serve";\n'),
      ["ratel-serve"],
    );
    assert.deepEqual(
      importedFrameworks(
        "typescript",
        'import Anthropic from "@anthropic-ai/sdk";\nimport { serve } from "@ratel-ai/sdk/serve";\n',
      ),
      ["anthropic", "ratel-serve"],
    );
    assert.deepEqual(importedFrameworks("python", "from ratel_ai import trace\n"), []);
  });
});
