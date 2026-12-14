/**
 * The prompt a person copies into their coding agent to set up Ratel from nothing: `ratel connect`
 * (sign-up, the project and its key, approved in the browser), then the Ratel MCP server, added
 * with the client's own command and signed in through the client's own OAuth, then the onboarding
 * steps that `onboarding_status` gives. A client loads a new MCP server only at session start, so
 * the prompt asks for a restart that resumes the conversation; the onboarding state is on the
 * server, so nothing is lost. It names no onboarding step itself, so a copied prompt does not go
 * stale: the server says what is left. The key never enters the prompt or the chat.
 */

/** The Ratel the CLI asks when given no `--url`. */
const CLI_DEFAULT_ORIGIN = "https://app.ratel.sh";

const CLI = "npx -y @ratel-ai/cli@latest";

export function agentSetupPrompt(origin: string): string {
  const base = origin.replace(/\/+$/, "");
  const url = base === CLI_DEFAULT_ORIGIN ? "" : ` --url ${base}`;
  const mcp = `${base}/api/mcp`;
  return [
    "Set up Ratel for the agent in this repo.",
    `1. Run \`${CLI} connect${url}\` and wait: I sign up and approve in the browser. It saves the key in .env. Never print the key.`,
    `2. Add the Ratel MCP server (HTTP, ${mcp}) to yourself as \`ratel\`. Claude Code: \`claude mcp add --transport http ratel ${mcp}\`. Codex: \`codex mcp add ratel --url ${mcp}\`. Cursor: add it to .cursor/mcp.json.`,
    "3. If the ratel tools are not loaded yet, ask me to restart you and wait (Claude Code: quit, then `claude --continue`; Codex: quit, then `codex resume --last`; Cursor: reload the window). Then ask me to sign in to the ratel MCP server and wait (Claude Code: /mcp, ratel, Authenticate; Codex: `codex mcp login ratel`; Cursor: Settings › MCP, Login).",
    "4. Call onboarding_status and do the steps in order. When a step needs me, give me its link and wait.",
  ].join("\n");
}
