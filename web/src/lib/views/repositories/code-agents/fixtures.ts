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

/**
 * One deployable app shaped like ratel-ai/ratel's `web`: a Next.js app with five model pipelines.
 * Each pipeline is a job whose kind is the parent agent key and whose model call names the child
 * key (`cluster_intents` → `intent_names`). Other files write the same strings in comments, SQL and
 * a feature table. Many shallow files (configs, scripts) sit around the agent code.
 */
export const PIPELINES_REPO: Readonly<Record<string, string>> = {
  "README.md": "# Platform\n",
  "web/package.json": JSON.stringify({
    name: "platform",
    dependencies: { ai: "^6.0.0", "@ai-sdk/anthropic": "^3.0.0", next: "^16.0.0" },
  }),
  "web/Dockerfile": 'FROM node:24-slim\nCOPY . .\nCMD ["node", "server.js"]\n',
  "web/README.md": "# web\n",
  "web/next.config.ts": "export default {};\n",
  "web/tsconfig.json": '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }\n',
  ...Object.fromEntries(
    Array.from({ length: 45 }, (_, i) => [
      `web/scripts/script-${i}.ts`,
      `export const S${i} = ${i};\n`,
    ]),
  ),
  "web/src/lib/agents/runtime/run.ts": `import type { ModelMessage } from "ai";
import { callAgentModel } from "./model";
import { PROJECT_AGENT_SYSTEM } from "./prompt";

/** One agent run: the \`agent_run\` job of a thread. */
export async function runAgent(messages: ModelMessage[]) {
  return callAgentModel(PROJECT_AGENT_SYSTEM, messages);
}
`,
  "web/src/lib/agents/runtime/model.ts": `import { anthropic } from "@ai-sdk/anthropic";
import { generateText, tool } from "ai";
import { z } from "zod";

export const AGENT_MODEL = "claude-sonnet-5-5";

export const searchTraces = tool({
  description: "Search the project's traces.",
  inputSchema: z.object({ query: z.string() }),
  execute: async ({ query }) => [query],
});

export async function callAgentModel(system: string, messages: unknown[]) {
  return generateText({ model: anthropic(AGENT_MODEL), system, messages, tools: { searchTraces } });
}
`,
  "web/src/lib/agents/runtime/prompt.ts":
    'export const PROJECT_AGENT_SYSTEM = "You are the project agent. Answer with proof.";\n',
  "web/src/lib/agents/runtime/job.ts": `import { trackModelCall } from "@/lib/platform/model-call";
import { runAgent } from "./run";

export const runJob = (messages: never[]) =>
  trackModelCall({ feature: "project_agent", payer: "customer" }, () => runAgent(messages));
`,
  "web/src/lib/agents/threads/store.ts": 'export const AGENT_RUN_JOB = "agent_run";\n',
  "web/src/lib/ingest/trace-events/turns-schedule.ts":
    'export const AGENT_RUN_EVENT_TYPE = "agent_run";\n',
  "web/src/lib/platform/model-call.ts":
    "export async function trackModelCall<T>(_meta: object, work: () => Promise<T>) {\n  return work();\n}\n",
  "web/src/lib/readings/intent-engine/jobs.ts":
    '/** Queueing the `cluster_intents` job. */\nexport const CLUSTER_INTENTS_JOB = "cluster_intents" as const;\n',
  "web/src/lib/readings/intent-engine/names-job.ts": `import { anthropic } from "@ai-sdk/anthropic";
import { generateObject } from "ai";
import { trackModelCall } from "@/lib/platform/model-call";

const NAMES_SYSTEM = "Name each cluster of asks in three words.";

export const nameClusters = (asks: string[]) =>
  trackModelCall({ feature: "intent_names" }, () =>
    generateObject({ model: anthropic("claude-haiku-5-5"), system: NAMES_SYSTEM, prompt: asks.join("\\n") }),
  );
`,
  "web/src/lib/readings/topics/queries.ts":
    'export const ASSIGN_TOPICS_JOB_KIND = "assign_topics";\n',
  "web/src/lib/readings/topics/job.ts": `import { anthropic } from "@ai-sdk/anthropic";
import { generateText } from "ai";

export const nameTopics = () =>
  generateText({
    model: anthropic("claude-haiku-5-5"),
    system: "Name each topic.",
    prompt: "",
    experimental_telemetry: { isEnabled: true, functionId: "topics_names" },
  });
`,
  "web/src/lib/readings/trace-signals/workflows/label-job.ts": `import { generateText } from "ai";

export const LABEL_WORKFLOWS_JOB_KIND = "label_workflows";

export const labelWorkflows = (model: never) =>
  generateText({ model, prompt: "", experimental_telemetry: { functionId: "workflow_label" } });
`,
  "web/src/lib/views/fix-drafts/resolve.ts":
    'export const queueDraft = (enqueue: (job: object) => void) => enqueue({ kind: "draft_fix", payload: {} });\n',
  "web/src/lib/views/fix-drafts/model.ts": `import { anthropic } from "@ai-sdk/anthropic";
import { streamText } from "ai";

export const DRAFT_FEATURE = "eval_gate_fix_draft";

export const draftFix = () => streamText({ model: anthropic("claude-sonnet-5-5"), prompt: "" });
`,
  // The same strings where no agent is: a feature table, a settings check, SQL and comments.
  "web/src/lib/readings/models/features.ts": `export const FEATURES = [
  { id: "workflow_label" },
  { id: "intent_names" },
  { id: "topics_names" },
  { id: "eval_gate_fix_draft" },
];
`,
  "web/src/lib/console/model-features/checks.ts": `export const CHECKS = [
  { id: "intent_names", feature: "intent_names" },
  { id: "topics_names", feature: "topics_names" },
  { id: "workflow_label", feature: "workflow_label" },
];
`,
  "web/src/lib/jobs/schema.ts": `// A job kind, e.g. "cluster_intents".
export const indexes = (sql: (s: TemplateStringsArray) => string) => [
  sql\`kind = 'cluster_intents'\`,
  sql\`kind = 'label_workflows'\`,
  sql\`kind = 'draft_fix'\`,
];
`,
  "web/src/lib/agents/runtime/job.test.ts": 'const feature = "project_agent";\n',
};

/** The agent keys of {@link PIPELINES_REPO}'s traces: each parent with the child it calls. */
export const PIPELINES: readonly (readonly [string, string])[] = [
  ["cluster_intents", "intent_names"],
  ["assign_topics", "topics_names"],
  ["agent_run", "project_agent"],
  ["label_workflows", "workflow_label"],
  ["draft_fix", "eval_gate_fix_draft"],
];
