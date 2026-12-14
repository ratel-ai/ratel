import assert from "node:assert/strict";
import { test } from "node:test";
import { localImports } from "./imports";

test("a TypeScript source's relative and @/ imports, not its packages", () => {
  const files = new Set([
    "web/src/lib/agents/runtime/run.ts",
    "web/src/lib/agents/runtime/model.ts",
    "web/src/lib/agents/runtime/prompt/index.ts",
    "web/src/lib/agents/memory/domain.ts",
    "web/src/lib/util.ts",
  ]);
  const source = `import type { ModelMessage } from "ai";
import { memoryPromptBlock } from "@/lib/agents/memory/domain";
import { type AgentModel } from "./model";
import { projectAgentSystemPrompt } from "./prompt";
const util = await import("../../util.js");
`;
  assert.deepEqual(
    localImports(
      { path: "web/src/lib/agents/runtime/run.ts", source, folder: "web", language: "typescript" },
      files,
    ),
    [
      "web/src/lib/agents/memory/domain.ts",
      "web/src/lib/agents/runtime/model.ts",
      "web/src/lib/agents/runtime/prompt/index.ts",
      "web/src/lib/util.ts",
    ],
  );
});

test("a Python source's relative and project modules, not its packages", () => {
  const files = new Set([
    "svc/support/main.py",
    "svc/support/prompts.py",
    "svc/support/tools/__init__.py",
    "svc/support/db.py",
  ]);
  const source = `from agents import Agent
from .prompts import SYSTEM
from . import tools
import support.db
`;
  assert.deepEqual(
    localImports({ path: "svc/support/main.py", source, folder: "svc", language: "python" }, files),
    ["svc/support/prompts.py", "svc/support/tools/__init__.py", "svc/support/db.py"],
  );
});
