/**
 * The prompt that the New sandbox dialog hands to the customer's coding agent ("Copy this prompt
 * for your agent"): what it needs to make the agent of this repository a sandbox, check it
 * and push it, in one paste. The same idea as the onboarding prompt (`agent-prompt.ts`), for
 * sandboxes.
 *
 * Pure, so what we tell someone's agent is reviewable and tested (setup-prompt.test.ts). It never
 * carries a key or a secret value: the agent reads `RATEL_API_KEY` from the environment, which the
 * person sets, and secret values go in the Secrets of the sandbox on Ratel.
 */

/** The adapters of ratel-sdk: one per framework, each applies the tool modes of a run. */
export const SANDBOX_ADAPTERS_URL = "https://github.com/ratel-ai/ratel-sdk/tree/main/src/adapters";
/** The reference of the CLI: init, doctor, push, run. */
export const RATEL_CLI_URL = "https://github.com/ratel-ai/ratel-sdk/tree/main/src/cli/ts";

export interface SandboxPromptTarget {
  /** The display name of the project. */
  projectName: string;
  projectId: string;
  /** The public address of this server, with no trailing slash. */
  ratelUrl: string;
}

/** Quote a value that the person or the deployment chose, so it cannot break out of its sentence. */
function quoted(value: string): string {
  return JSON.stringify(value);
}

/**
 * The prompt, as Markdown an agent reads top to bottom. One line per item, unwrapped: the dialog
 * soft-wraps it to its own width.
 */
export function buildSandboxPrompt(target: SandboxPromptTarget): string {
  const base = target.ratelUrl.replace(/\/+$/, "");
  const sandboxes = `${base}/project/${target.projectId}/sandboxes`;
  return [
    `Make the AI agent of this repository a sandbox of the Ratel project ${quoted(target.projectName)}, so Ratel can run it for evals.`,
    "",
    "## What you need",
    "",
    `- Server: run \`export RATEL_BASE_URL=${base}/api/v1\` (with /api/v1) in the shell before doctor and push.`,
    "- API key: the RATEL_API_KEY environment variable, a key of this project with full access. I set it myself. Never ask me to paste the key into this chat, never write it in a file, never commit it.",
    "- The contract: Ratel posts each run to the agent's image (POST /ratel/run on $PORT). Each run sets the mode of each tool: simulated answers from a fake, recorded from results saved from a trace, live runs the tool. An adapter applies the modes, so simulated and recorded tools never run.",
    `- Adapters, one per framework: ${SANDBOX_ADAPTERS_URL}. The CLI: ${RATEL_CLI_URL}. Read the README of the adapter for this framework when something below does not fit.`,
    "",
    "## Steps",
    "",
    "1. Run `npx @ratel-ai/cli init` in the folder of the agent. It reads the project and writes what is missing: ratel.yaml, a Dockerfile, ratel.fakes.json for eve, and an entry (ratel.serve.ts) for frameworks that need one. For eve the entry is the ratel-eve command of the Dockerfile. Read what it prints under Next, and do each step.",
    "2. Plug in the adapter of the framework:",
    '   - eve: add `ratelSandbox()` from "@ratel-ai/eve/auth" first in the `auth` of agent/channels/eve.ts. The image runs `ratel-eve`. Put the fake answer of each tool in ratel.fakes.json.',
    '   - Vercel AI SDK, Mastra, OpenAI Agents, LangGraph: in ratel.serve.ts, call the agent with its tools wrapped by `sandboxTools(tools, { fakes })` from "@ratel-ai/vercel-ai-sdk/serve", "@ratel-ai/mastra/serve", "@ratel-ai/openai-agents/serve" or "@ratel-ai/langgraph/serve".',
    '   - Any other Node.js agent: `serve(run)` and `tool(name, { execute, fake })` from "@ratel-ai/sdk/serve".',
    '   - Python: a command-mode agent reads one run on stdin and writes {"output": ...} on stdout.',
    "3. Give each tool with a side effect or a cost (payments, messages, writes, paid APIs) a fake that returns what the real tool would, in the same shape: in ratel.fakes.json for eve (replace each null that init wrote), in `fakes` elsewhere. In ratel.yaml, set a tool to live only for tools that are safe to run for real (read-only ones), and keep the rest simulated.",
    "4. In ratel.yaml, make input.example a real request for this agent (init writes a generic one). List under secrets the names of the variables the agent needs (model keys, API keys), never their values. I set the values on Ratel, in the Secrets of the sandbox.",
    "5. Check it with `npx @ratel-ai/cli doctor`: it runs input.example with every tool simulated, as Ratel's smoke check does. Fix each ✗. Fix each ! too, unless you can say why it is fine: a tool call that fails with no_fake needs a fake. A secret that is not set on this machine is fine: tell me which ones Ratel needs.",
    "6. Push it with `npx @ratel-ai/cli push`. Do not commit generated files with a secret in them.",
    "",
    "## Done when",
    "",
    `- The push ends with a ready version and the sandbox shows at ${sandboxes}.`,
    "- Tell me the names of the secrets to set on Ratel, the tools you set live, and the fakes you wrote.",
  ].join("\n");
}
