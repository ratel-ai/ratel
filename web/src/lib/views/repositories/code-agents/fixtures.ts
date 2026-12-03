import type { TreeFile } from "./domain/candidates";

/**
 * Test fixtures: two small repositories, one Python agent and one TypeScript agent, each with the
 * files a real one has around it (a test, a helper, a `.env`, a lock file, a vendored package).
 * `MONOREPO` holds both under `agents/`.
 */

export const PYTHON_REPO: Readonly<Record<string, string>> = {
  "README.md": "# Support agent\n",
  "pyproject.toml": `[project]
name = "support-agent"
dependencies = ["openai-agents>=0.3", "httpx"]
`,
  Dockerfile: 'FROM python:3.12-slim\nCOPY . .\nCMD ["python", "-m", "support.main"]\n',
  "ratel.yaml": "name: support\n",
  ".env": "OPENAI_API_KEY=sk-live-not-for-the-model\n",
  "support/__init__.py": "",
  "support/main.py": `from agents import Agent, Runner, function_tool
from agents.mcp import MCPServerStreamableHttp
from support.prompts import SYSTEM

@function_tool
def refund_order(order_id: str) -> str:
    """Refund an order once."""
    return "ok"

docs = MCPServerStreamableHttp(params={"url": "https://docs.example.com/mcp"})

agent = Agent(
    name="Support",
    instructions=SYSTEM,
    model="gpt-5.1",
    tools=[refund_order],
    mcp_servers=[docs],
)

if __name__ == "__main__":
    print(Runner.run_sync(agent, "Where is my order?").final_output)
`,
  "support/prompts.py": 'SYSTEM = "You help customers with their orders. Never refund twice."\n',
  "support/db.py": "import sqlite3\n",
  "tests/test_main.py": "from agents import Agent, Runner\n",
  ".venv/lib/python3.12/site-packages/agents/__init__.py": "from agents import Agent, Runner\n",
};

export const TYPESCRIPT_REPO: Readonly<Record<string, string>> = {
  "package.json": JSON.stringify({
    name: "research-agent",
    dependencies: { ai: "^5.0.0", "@ai-sdk/anthropic": "^2.0.0", zod: "^4.0.0" },
  }),
  "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
  ".env.local": "ANTHROPIC_API_KEY=sk-ant-not-for-the-model\n",
  "deploy/Dockerfile": "FROM node:24\n",
  Dockerfile: 'FROM node:24-slim\nCOPY . .\nCMD ["node", "dist/agent.js"]\n',
  "src/agent.ts": `import { anthropic } from "@ai-sdk/anthropic";
import { generateText, stepCountIs, tool } from "ai";
import { z } from "zod";
import { SYSTEM } from "./prompt";

export const searchPapers = tool({
  description: "Search papers by topic.",
  inputSchema: z.object({ topic: z.string() }),
  execute: async ({ topic }) => [topic],
});

export async function research(question: string) {
  return generateText({
    model: anthropic("claude-sonnet-5-5"),
    system: SYSTEM,
    prompt: question,
    tools: { searchPapers },
    stopWhen: stepCountIs(5),
  });
}
`,
  "src/prompt.ts": 'export const SYSTEM = "You are a careful research assistant.";\n',
  "src/format.ts": "export const format = (s: string) => s.trim();\n",
  "src/agent.test.ts": 'import { generateText } from "ai";\n',
  "node_modules/ai/index.js": 'import { generateText } from "ai";\n',
};

/** Both agents in one repository, each in its own folder. */
export const MONOREPO: Readonly<Record<string, string>> = {
  "README.md": "# Agents\n",
  ...prefixed("agents/support", PYTHON_REPO),
  ...prefixed("agents/research", TYPESCRIPT_REPO),
};

/** The tree entries of a repository's files, as the GitHub App reads them. */
export function treeFiles(files: Readonly<Record<string, string>>): TreeFile[] {
  return Object.entries(files)
    .map(([path, content]) => ({ path, size: Buffer.byteLength(content, "utf8") }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

function prefixed(folder: string, files: Readonly<Record<string, string>>): Record<string, string> {
  return Object.fromEntries(Object.entries(files).map(([path, c]) => [`${folder}/${path}`, c]));
}
