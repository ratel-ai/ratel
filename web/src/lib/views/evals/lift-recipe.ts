/**
 * The lift recipe (ADR 0018): how a coding agent makes an agent runnable on its
 * own, so Ratel can run it in a sandbox. One text, read by the evals setup
 * guide (evals_setup_guide, its HTTP route and `ratel guide`) and rendered as
 * the skill file that `ratel init` writes into the customer's repository.
 */

/** Where `ratel init` writes the skill file, from the root of the repository. */
export const LIFT_SKILL_PATH = ".claude/skills/ratel-lift/SKILL.md";

/** The name of the skill. */
export const LIFT_SKILL_NAME = "ratel-lift";

/** When a coding agent should use the skill: the description of the skill file. */
export const LIFT_SKILL_DESCRIPTION =
  "Make an agent runnable on its own so Ratel can run it in a sandbox and evaluate it: " +
  "a factory with injected dependencies, no side effects at import, the tools hook on its " +
  "tools, and a sandbox entry, proven with `ratel doctor`. Use when an agent is built inside " +
  "an app (a route handler, a server, a worker) and `ratel doctor` cannot run it alone.";

/** The title of the recipe, as a section of the guide. */
export const LIFT_RECIPE_TITLE = "Lift the agent out of its app";

/** The steps of the recipe, in order. Markdown, without the title. */
export const LIFT_RECIPE_STEPS = `Ratel runs the agent in a sandbox: \`serve()\` gets a run request, builds the agent and answers. An agent built inside an app (a route handler, a server start-up, a module that reads secrets when it is imported) cannot run that way until it is lifted out. Do these steps in order.

1. **Ask first.** List the files the lift will change and what changes in each, and ask the person before you refactor anything. Change nothing they did not agree to.
2. **A factory with injected dependencies.** Write \`createAgent(deps)\` (Python: \`create_agent(deps)\`). It builds the agent from what it is given: the model, the clients, the settings. It reads no environment variable and opens no connection itself. The app calls it with its real dependencies, the sandbox entry with its own.
3. **No side effects at import.** Importing the agent's modules must not read a secret, open a connection, start a server or call the network. Move that work into the app's start-up or into \`deps\`.
4. **The tools hook on the tools.** Build each tool the agent defines with its adapter's constructor and a \`fake\`: swap \`import { tool } from "ai"\` for \`import { tool } from "@ratel-ai/vercel-ai-sdk"\` (Pydantic AI: \`from ratel_ai_pydantic_ai import Tool\`), and add \`fake\`: a function of the tool's input that returns its output, or a fixed output. Tools the agent does not construct (an MCP server, a toolkit) go through \`ratelTools(tools, aiSdk(), { fakes })\` of \`@ratel-ai/sdk/tools\` (Python: \`ratel_tools(tools, adapter, fakes=...)\` of \`ratel_ai.tools\`). Each tool then declares itself to Ratel and follows the mode of each run (simulated, recorded, live) and the description a run sets.
5. **Context functions with the modes.** A function the code calls on its own (not the model) that reaches the outside, such as loading the customer profile before the prompt or a retrieval, goes through \`tool(name, { execute, fake })\` of \`@ratel-ai/sdk/serve\` (Python: \`tool(name, execute, fake)\` of \`ratel_ai.serve\`). List it under \`tools\` in \`ratel.yaml\` like any tool.
6. **A sandbox entry.** In its own file, build the agent inside each run: \`serve(async ({ input, params }) => (await createAgent(depsFor(params))).reply(input))\`. Building it inside the run lets a run change a tool's description. \`ratel.yaml\` names this entry; \`ratel init\` writes both.
7. **Prove it.** Run \`ratel doctor\`. It starts the sandbox with the app's secrets unset and every tool simulated, and passes when the run answers, no tool call fails with \`no_fake\` or runs live, and every tool in \`ratel.yaml\` is declared. Fix what it reports and run it again.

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
