/**
 * The lift recipe (ADR 0019): how a coding agent makes an agent runnable on its
 * own, so Ratel can run it in a sandbox. One text, read by the evals setup
 * guide (evals_setup_guide, its HTTP route and `ratel guide`) and rendered as
 * the skill file that `ratel init` writes into the customer's repository.
 */

import { EVAL_ENTRY, FAKE_BY_NAME, FAKE_OF_TOOL } from "@/lib/views/sandboxes/framework-adapters";

/** Where `ratel init` writes the skill file, from the root of the repository. */
export const LIFT_SKILL_PATH = ".claude/skills/ratel-lift/SKILL.md";

/** The name of the skill. */
export const LIFT_SKILL_NAME = "ratel-lift";

/** When a coding agent should use the skill: the description of the skill file. */
export const LIFT_SKILL_DESCRIPTION =
  "Make an agent runnable on its own so Ratel can run it in a sandbox and evaluate it: " +
  "a factory with injected dependencies, no side effects at import, context functions with the " +
  "modes, and an eval entry that serves the agent with its fakes, proven with `ratel doctor`. " +
  "Use when an agent is built inside " +
  "an app (a route handler, a server, a worker) and `ratel doctor` cannot run it alone.";

/** The title of the recipe, as a section of the guide. */
export const LIFT_RECIPE_TITLE = "Lift the agent out of its app";

/** The steps of the recipe, in order. Markdown, without the title. */
export const LIFT_RECIPE_STEPS = `Ratel runs the agent in a sandbox: an eval entry gets each run request, runs the agent and answers. An agent built inside an app (a route handler, a server start-up, a module that reads secrets when it is imported) cannot run that way until it is lifted out. Do these steps in order.

1. **Ask first.** List the files the lift will change and what changes in each, and ask the person before you refactor anything. Change nothing they did not agree to.
2. **A factory with injected dependencies.** Write \`createAgent(deps)\` (Python: \`create_agent(deps)\`). It builds the agent from what it is given: the model, the clients, the settings. It reads no environment variable and opens no connection itself. The app calls it with its real dependencies, the eval entry with its own.
3. **No side effects at import.** Importing the agent's modules must not read a secret, open a connection, start a server or call the network. Move that work into the app's start-up or into \`deps\`.
4. **Context functions with the modes.** A function the code calls on its own (not the model) that reaches the outside, such as loading the customer profile before the prompt, a retrieval or a memory read, goes through the core's function wrapper: \`tool(name, { execute })\` of \`@ratel-ai/sdk/serve\` (Python: \`tool(name, execute)\` of \`ratel_ai.serve\`). It then follows the mode of each run (simulated, recorded, live) like a tool. List it under \`tools\` in \`ratel.yaml\`.
5. **The eval entry.** In its own file, serve the agent with the \`serve\` of its framework's package: \`${EVAL_ENTRY.ts}\` (Python: \`${EVAL_ENTRY.python}\`), such as \`import { fake, serve } from "@ratel-ai/vercel-ai-sdk"\` or \`from ratel_ai_pydantic_ai import fake, serve\`. \`serve\` takes what the framework calls the agent (a \`ToolLoopAgent\` or a function that calls \`generateText\`, a Mastra, OpenAI Agents or Pydantic AI \`Agent\`, a compiled LangGraph graph, the Claude Agent SDK options). It reads every tool of the agent, MCP tools included, declares them to Ratel and applies the mode and the description of each run. Give each tool and each context function a fake in \`fakes\`: \`${FAKE_OF_TOOL}\` takes the tool itself and is typed from it, such as \`fake(refundOrder, ({ orderId }) => ({ orderId, status: "refunded" }))\`, and \`${FAKE_BY_NAME}\` only for an MCP tool or a context function, such as \`fake("search_docs", [])\`. Fakes live only in this file, never in the agent's code. \`ratel.yaml\` names this entry; \`ratel init\` writes both.
6. **Prove it.** Run \`ratel doctor\`. It starts the eval entry with the app's secrets unset and every tool simulated, and passes when the run answers, no tool call fails with \`no_fake\` or runs live, and every tool in \`ratel.yaml\` is declared. Fix what it reports and run it again.

In the app, \`withRatel(agent)\` (Python: \`with_ratel(agent)\`) of the same package is optional: it returns the same agent and sends its tools to Ratel from production. It takes no fakes.

Never ask the person for the value of a secret: name the environment variables the agent needs, and the person sets them in the console.`;

/** The recipe as a section of the setup guide. */
export function liftRecipeSection(): string {
  return `## ${LIFT_RECIPE_TITLE}\n\n${LIFT_RECIPE_STEPS}\n`;
}

/** The skill file that `ratel init` writes at {@link LIFT_SKILL_PATH}. */
export function liftSkillFile(): string {
  return [
    "---",
    `name: ${LIFT_SKILL_NAME}`,
    `description: ${JSON.stringify(LIFT_SKILL_DESCRIPTION)}`,
    "---",
    "",
    `# ${LIFT_RECIPE_TITLE}`,
    "",
    LIFT_RECIPE_STEPS,
    "",
  ].join("\n");
}
