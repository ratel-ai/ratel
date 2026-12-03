/** One changed file of a commit, with its changed lines when GitHub gave the patch. */
export type ChangedPath = { path: string; previousPath?: string; patch?: string };

/** The files that name an agent's dependencies. A change of one can change what the agent runs. */
const MANIFEST =
  /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|pyproject\.toml|poetry\.lock|uv\.lock|Pipfile(\.lock)?|requirements[^/]*\.txt|setup\.py|setup\.cfg)$/;

/**
 * A line that defines a tool in the SDKs Ratel finds (OpenAI Agents, LangChain/LangGraph, Vercel
 * AI SDK, Mastra, Anthropic, Claude Agent SDK, CrewAI, Pydantic AI, MCP) or Ratel's own `tool()`.
 */
const TOOL_DEFINITION =
  /(@(function_)?tool\b|\bfunction_tool\s*\(|\b(create|define)Tool\s*\(|\btool\s*\(|\bTool\s*\(|\bStructuredTool\b|\bDynamicStructuredTool\b|\b(server|mcp)\.tool\s*\(|\.registerTool\s*\(|\binput_schema\b|\binputSchema\b|\btools\s*[:=]\s*\[|@agent\.tool\b|@mcp\.tool\b)/;

export type RebuildDecision = { build: true; why: string } | { build: false; why: string };

/** Whether a path is inside the agent's folder (`""` is the repository root: every path). */
export function inFolder(folder: string, path: string): boolean {
  if (!folder) return true;
  const prefix = folder.endsWith("/") ? folder : `${folder}/`;
  return path === folder || path.startsWith(prefix);
}

/**
 * The rule that starts a build (decision rebuild-rule). A push to the default branch builds when it
 * touches a file in the agent's folder. A pull request builds only when, in that folder, it changes
 * a dependency manifest or a line that defines a tool: a change of a prompt, of a tool's body or of
 * other code reuses the version of the default branch (the simulated tool replaces the body).
 */
export function decideRebuild(
  kind: "push" | "pull_request",
  folder: string,
  files: readonly ChangedPath[],
): RebuildDecision {
  const own = files.filter(
    (file) =>
      inFolder(folder, file.path) || (file.previousPath && inFolder(folder, file.previousPath)),
  );
  if (own.length === 0) return { build: false, why: "no file of the agent's folder changed" };
  if (kind === "push")
    return { build: true, why: `${own.length} file(s) of the agent's folder changed` };
  const manifest = own.find((file) => MANIFEST.test(file.path));
  if (manifest) return { build: true, why: `the dependency manifest ${manifest.path} changed` };
  const tool = own.find(changesTool);
  if (tool) return { build: true, why: `${tool.path} changes a tool` };
  return { build: false, why: "no tool and no dependency changed" };
}

/** Whether a changed file adds or removes a line that defines a tool. */
function changesTool(file: ChangedPath): boolean {
  // No patch: GitHub leaves it out of a large or binary file.
  if (file.patch === undefined) return false;
  return changedLines(file.patch).some((line) => TOOL_DEFINITION.test(line));
}

/** The added and removed lines of a patch, without their `+` or `-`. */
function changedLines(patch: string): string[] {
  return patch
    .split("\n")
    .filter(
      (line) => (line.startsWith("+") || line.startsWith("-")) && !/^(\+\+\+|---) /.test(line),
    )
    .map((line) => line.slice(1));
}
