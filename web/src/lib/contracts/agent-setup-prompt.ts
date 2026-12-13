/**
 * The prompt a person copies into their coding agent to set up Ratel from nothing: `ratel connect`
 * (sign-up, the project and its key, approved in the browser), `ratel mcp add` (the MCP server,
 * signed in through the client's own OAuth), then the onboarding steps that `onboarding_status`
 * gives. It names no step itself, so a copied prompt does not go stale: the server says what is
 * left. The key never enters the prompt or the chat.
 */

/** The Ratel the CLI asks when given no `--url`. */
const CLI_DEFAULT_ORIGIN = "https://app.ratel.sh";

const CLI = "npx -y @ratel-ai/cli@latest";

export function agentSetupPrompt(origin: string): string {
  const base = origin.replace(/\/+$/, "");
  const url = base === CLI_DEFAULT_ORIGIN ? "" : ` --url ${base}`;
  return [
    "Set up Ratel for the agent in this repo.",
    `1. Run \`${CLI} connect${url}\` and wait: I sign up and approve in the browser. It saves the key in .env. Never print the key.`,
    `2. Run \`${CLI} mcp add${url}\`, then ask me to sign in to the Ratel MCP server and wait.`,
    "3. Call onboarding_status and do the steps in order. When a step needs me, give me its link and wait.",
  ].join("\n");
}
