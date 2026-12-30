import { API_KEY_SCOPE_INFO, type ApiKeyScope } from "@/lib/platform/api-keys/scopes";
import { LIFT_RECIPE_STEPS, LIFT_RECIPE_TITLE } from "./lift-recipe";

/** What a project key needs for `ratel push` and for the evals API, and nothing more. */
const KEY_SCOPES: readonly ApiKeyScope[] = [
  "sandboxes:read",
  "sandboxes:write",
  "evals:read",
  "evals:write",
];

/**
 * The one path from an agent to an eval run compared with a pinned baseline, for a coding agent to
 * follow. `evals_setup_guide` (MCP) and `GET /api/v1/evals/setup-guide` both return this text, and
 * a test checks that every tool id in it exists. Step 1 is the lift recipe of ADR 0021
 * (`lift-recipe.ts`). Secrets are named, never valued.
 */
export const EVALS_SETUP_GUIDE = `# Set up evals for an agent

Sandbox evals run a pushed version of the agent on a dataset and compare the run with a pinned baseline. Follow the steps in order: each one names the tool or the command. To check a fix before it ships, use the eval gate (\`run_eval\`) instead.

## 1. ${LIFT_RECIPE_TITLE}

${LIFT_RECIPE_STEPS}

## 2. Run \`ratel init\`

The \`ratel\` commands of this guide come from the npm package \`@ratel-ai/cli\`, version 0.4.0 or later: run each one as \`npx @ratel-ai/cli <command>\` (\`npx @ratel-ai/cli init\`), or install the package in the project. Its versions 0.2.0 and lower are another tool, the old MCP gateway CLI.

Run it in the agent's folder. It writes \`ratel.yaml\` (the entry, the input example, the params, the tools and the names of the secrets the agent reads) and, when there is none, the eval entry of step 1: \`serve(agent, { fakes })\` from the agent's framework package.

## 3. Run \`ratel doctor\`

Fix what it reports and run it again until it passes.

## 4. A person sets the secrets

\`ratel.yaml\` names each secret the agent reads, such as \`OPENAI_API_KEY\`. Tell the person which names to set and where: the Secrets section of the sandbox in the console, or Project secrets below the table of the Sandboxes page. Never ask for a value, never put one in a tool call, a file or a message, and never print one. \`sandbox_get_version\` shows each declared secret as \`sandbox\`, \`project\` or \`missing\`.

## 5. A person makes the project key

The \`ratel\` commands from here on need a key of this project. It is for these commands, not for your MCP connection. Ask the person to do this one time, before the push:

- Make a key in Settings › API keys, with the access Custom and only these scopes:
${KEY_SCOPES.map((scope) => `  - ${API_KEY_SCOPE_INFO[scope].label} (\`${scope}\`)`).join("\n")}
- Set the key as \`RATEL_API_KEY\` in the environment of the commands.
- Set \`RATEL_BASE_URL\` to the API root of this Ratel server, with /api/v1: \`https://<server>/api/v1\`.

A dataset from recent traces can need one more scope. Step 7 names it: read that step before you ask, so the person makes the key one time.

The person sets the key themself. Never ask for its value, never print it, never write it in a file, never commit it.

A key that \`ratel connect\` saves only sends traces, so \`ratel push\` refuses it. The one exception is a connect code that a person made to permit pushes (\`ratel connect --code <code>\`): its key also has \`sandboxes:read\` and \`sandboxes:write\`, but no evals scope.

## 6. Run \`ratel push\`

It builds the image and uploads it as a new version. Wait until \`sandbox_list\` shows a ready version, read how to call it with \`sandbox_get_version\`, and try one input with \`sandbox_run\`.

## 7. Build a dataset from recent traces

Find real turns with \`list_traces\`. Create a fixed dataset with \`evals_create_dataset\` and add each turn with \`evals_add_dataset_row\` (its turnId). Or create a query dataset (kind "last_traces") and check what it reads with \`evals_preview_dataset\`. Copying a turn reads captured text, which the evals scopes alone do not allow: an API key needs \`content:read\` next to \`evals:read\` and \`evals:write\`, and the project needs content reading turned on. Both are a person's step, like the secrets: tell the person to turn on content reading in project Settings and to give the key \`content:read\` in Settings › API keys. A tool that meets withheld text returns that step and the Settings link.

## 8. Create the eval

Pick scorers with \`evals_list_scorers\`, then call \`evals_create\` with the sandbox, the dataset and the scorers. When the output must be exactly the expected answer of its row, as for a router, a classifier or an extractor, use the pre-defined scorer "Output equals the expected answer" or "Output field equals the expected answer": no judge runs. Give each row its \`expectedOutput\`. A row from a trace has none by itself, and with a gating scorer that needs one its trial is invalid. For such rows use a scorer such as "Answer follows the instructions".

## 9. Start the first run

Call \`evals_start_run\` with the eval, then \`evals_get_run\` with its runId. Call \`evals_get_run\` again while the state is running.

## 10. Pin the baseline

When the run is complete and its scores are right, pin it with \`evals_pin_baseline\`.

## 11. After a change

Push the changed agent with \`ratel push\`, start a run with \`evals_start_run\`, and compare it with the baseline with \`evals_compare\`. Pin the new run only when it becomes the new reference.

A run takes the newest ready version of the default branch. It never takes a version of a pull request (\`ratel push --ci\` on a pull request) by itself: give the id of that version as \`sandboxVersion\`. \`sandbox_list\` marks such a version with \`onlyById\`.

A run uses the matrix that is saved on the eval, one variant for each combination. A param that you give replaces its part of the matrix. A default value does not replace it in \`ratel eval run\`, which sends each default of \`ratel.yaml\`, and in an API request that names a version id, or \`latest\` with a sandbox. To run only the default values, send \`"matrix": {}\` to the API or to \`evals_start_run\`, or turn the matrix off in "New run". When the note of \`ratel eval run\` says that the run uses only a value that you did not give, your \`ratel.yaml\` has another default than the version.

When a tool result has \`personStep\`, relay that sentence to the person with its \`consoleUrl\`: only they can do it.
`;
