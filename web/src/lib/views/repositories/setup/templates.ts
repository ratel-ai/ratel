/**
 * The workflow of `@ratel-ai/cli` (`src/cli/ts/templates/ratel.yml` in ratel-sdk), copied here so
 * the console and MCP give the same workflow as `ratel init --ci`. `__fixtures__/` holds the file
 * as the SDK ships it; `templates.test.ts` keeps this copy equal to it. To update: copy the SDK
 * file into `__fixtures__/`, then paste it here. The setup prompt is not here: both of its
 * variants come from `lib/views/sandboxes/setup-prompt.ts` (`setupPromptFor`).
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

const CONFIG_LINE = /^( {2}RATEL_CONFIG: ).*$/m;
const BRANCHES_LINE = /^( {4}branches: )\[main\]$/m;
/** The characters of a folder that the workflow and the prompt may hold. */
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

/** A path as one YAML scalar: plain when it is safe, else double-quoted (JSON is valid YAML). */
function yamlScalar(path: string): string {
  return /^[A-Za-z0-9_./-]+$/.test(path) ? path : JSON.stringify(path);
}
