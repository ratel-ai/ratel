/**
 * The setup files of `@ratel-ai/cli` (`src/cli/ts/templates/` in ratel-sdk), copied here so the
 * console and MCP give the same workflow and prompt as `ratel init --ci`. `__fixtures__/` holds
 * the files as the SDK ships them; `templates.test.ts` keeps these copies equal to them. To
 * update: copy the SDK files into `__fixtures__/`, then paste them here.
 */

/** Where the workflow goes, from the root of the repository. */
export const WORKFLOW_PATH = ".github/workflows/ratel.yml";

export const WORKFLOW_TEMPLATE = `# .github/workflows/ratel.yml, written by \`ratel init --ci\`.
# Each commit of a pull request and of main becomes a version on Ratel. Ratel reads the diff and
# runs the evals that the change touches. On main, the evals job also compares the evals of the
# version that this commit pushed with their baselines: a regression fails the check.
name: Ratel
on:
  push:
    branches: [main]
  pull_request:
permissions:
  contents: read
env:
  # The ratel.yaml of the agent, from the root of the repository.
  RATEL_CONFIG: ratel.yaml
jobs:
  push:
    # GitHub gives no secrets to a pull request from a fork or from Dependabot: skip it.
    if: github.event_name == 'push' || (github.event.pull_request.head.repo.full_name == github.repository && github.actor != 'dependabot[bot]')
    runs-on: ubuntu-latest
    outputs:
      version: \${{ steps.push.outputs.version }}
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0 # the base commit, for the diff
          ref: \${{ github.event.pull_request.head.sha || github.sha }}
      - id: push
        run: |
          npx @ratel-ai/cli push --ci --json -f "$RATEL_CONFIG" > "$RUNNER_TEMP/ratel-push.json" || { code=$?; cat "$RUNNER_TEMP/ratel-push.json"; exit $code; }
          cat "$RUNNER_TEMP/ratel-push.json"
          echo "version=$(node -p 'require(process.env.RUNNER_TEMP + "/ratel-push.json").versionId')" >> "$GITHUB_OUTPUT"
        env:
          RATEL_API_KEY: \${{ secrets.RATEL_API_KEY }}
  evals:
    if: github.event_name == 'push'
    needs: push
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - run: npx @ratel-ai/cli eval run --version "$RATEL_VERSION" --compare-baseline -f "$RATEL_CONFIG"
        env:
          RATEL_API_KEY: \${{ secrets.RATEL_API_KEY }}
          RATEL_VERSION: \${{ needs.push.outputs.version }}
`;

export const SETUP_PROMPT_TEMPLATE = `# Set up the agent in \`{{agent_folder}}\` for Ratel

You are a coding agent. Do the steps below in this repository. Change only the files that the steps
name. Do not change the logic of the agent.

The agent is in the folder \`{{agent_folder}}\`. In these steps, "the folder" is this folder.

## 1. Expose the agent with \`serve()\`

1. Find the function that runs one turn of the agent. It takes the input and gives the output.
2. Make an entry point file in the folder. In this file, call \`serve()\` with a run function.
   - TypeScript: \`import { serve } from "@ratel-ai/sdk/serve";\`. Add \`@ratel-ai/sdk\` to the
     dependencies.
   - Python: \`from ratel_ai.serve import serve\`. Add \`ratel-ai\` to the dependencies.
3. The run function gets \`input\`, \`params\`, \`tools\` and \`runId\`. It returns the output as JSON.
4. Wrap each tool that writes data or calls an external system with \`tool()\` of
   \`@ratel-ai/sdk/serve\` (Python: \`ratel_ai.serve.tool\`). Give a \`fake\` to each tool that must not
   run for real in a test.
5. Do not start a server in a different way. \`serve()\` answers \`GET /ratel/health\` and
   \`POST /ratel/run\`. It reads the port from \`$PORT\`.

## 2. Write the Dockerfile

1. Write \`Dockerfile\` in the folder, if it does not exist.
2. The image installs the dependencies and starts the entry point of step 1.
3. Do not copy secrets into the image. Do not write an \`.env\` file into the image.

## 3. Write \`ratel.yaml\`

1. Write \`ratel.yaml\` in the folder. Use this shape:

   \`\`\`yaml
   name: <the name of the agent, lowercase, with hyphens>
   image: { dockerfile: Dockerfile, context: . }
   run: { mode: http, port: 8080, timeoutSeconds: 120 }
   input:
     example: <one real input of the agent>
   params:
     model: { type: string, default: <the model that the agent uses now> }
   secrets: [<the name of each API key that the agent reads, for example ANTHROPIC_API_KEY>]
   tools:
     <tool name>: { mode: simulated }
   network:
     allow: [<each host that the agent calls, for example api.anthropic.com>]
   \`\`\`

2. Write the names of the secrets only. Never write a secret value in \`ratel.yaml\`.
3. Give each tool of step 1 the mode \`simulated\`. Give a tool the mode \`live\` only if it reads data
   and writes nothing.

## 4. Add the workflow

1. Run this command from the root of the repository:

   \`\`\`sh
   npx @ratel-ai/cli init --ci -f "{{agent_folder}}/ratel.yaml"
   \`\`\`

2. The command writes \`.github/workflows/ratel.yml\`. Do not change its jobs.
3. The workflow reads the secret \`RATEL_API_KEY\` of the repository. Ratel sets this secret. Do not
   write the key in a file.

## 5. Check the agent

1. Run this command from the root of the repository:

   \`\`\`sh
   npx @ratel-ai/cli run --local -f "{{agent_folder}}/ratel.yaml"
   \`\`\`

2. The command builds the image, starts it and sends the example input.
3. If the command fails, read the error and the container logs. Fix the cause. Run the command
   again.
4. Stop when the command prints the output of the agent and exits with code 0.

## 6. Open a pull request

1. Put the changes on a new branch.
2. Open a pull request. In its description, write the command of step 5 and its output.
`;

const CONFIG_LINE = /^( {2}RATEL_CONFIG: ).*$/m;
const BRANCHES_LINE = /^( {4}branches: )\[main\]$/m;
/** The characters of a folder that the prompt may hold in its shell commands. */
const SAFE_FOLDER = /^[A-Za-z0-9._/ -]+$/;

/**
 * The workflow for the agent whose `ratel.yaml` is at `configPath` (from the root), as
 * `ratel init --ci -f <configPath>` writes it, on pushes to `defaultBranch` (the template says
 * `main`).
 */
export function workflowFor(
  configPath: string,
  defaultBranch = "main",
  /** With one workflow per agent, the folder in its name: "Ratel (agents/support)". */
  agentFolder?: string,
): string {
  const named = agentFolder
    ? WORKFLOW_TEMPLATE.replace(
        /^name: Ratel$/m,
        () => `name: ${yamlScalar(`Ratel (${agentFolder})`)}`,
      )
    : WORKFLOW_TEMPLATE;
  return named
    .replace(CONFIG_LINE, (_, key: string) => `${key}${yamlScalar(configPath)}`)
    .replace(BRANCHES_LINE, (_, key: string) => `${key}[${yamlScalar(defaultBranch)}]`);
}

/** A path that the workflow and the prompt may hold, as `ratel init --ci` takes it. */
export function isSafeConfigPath(path: string): boolean {
  return SAFE_FOLDER.test(path);
}

/** The setup prompt for the agent in `folder` (from the root), as `ratel init --ci --print-prompt` prints it. */
export function setupPromptFor(folder: string): string | null {
  if (!SAFE_FOLDER.test(folder)) return null;
  return SETUP_PROMPT_TEMPLATE.replaceAll("{{agent_folder}}", () => folder);
}

/** A path as one YAML scalar: plain when it is safe, else double-quoted (JSON is valid YAML). */
function yamlScalar(path: string): string {
  return /^[A-Za-z0-9_./-]+$/.test(path) ? path : JSON.stringify(path);
}
