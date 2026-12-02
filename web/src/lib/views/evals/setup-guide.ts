/**
 * The one path from an agent to an eval run compared with a pinned baseline, for a coding agent to
 * follow. `evals_setup_guide` (MCP) and `GET /api/v1/evals/setup-guide` both return this text, and
 * a test checks that every tool id in it exists. Secrets are named, never valued.
 */
export const EVALS_SETUP_GUIDE = `# Set up evals for an agent

Sandbox evals run a pushed version of the agent on a dataset and compare the run with a pinned baseline. Follow the steps in order: each one names the tool or the command. To check a fix before it ships, use the eval gate (\`run_eval\`) instead.

## 1. Make the agent runnable on its own

Ask the person first: show them the files this step touches and wait for their yes.

- Build the agent in a factory, \`createAgent(deps)\`, that takes the model, the clients and the settings it needs. Wrap its tools with the adapter's \`ratelTools()\` (in the release candidates, \`sandboxTools()\` from \`@ratel-ai/<framework>/serve\`).
- Importing the agent's modules reads no secret, opens no connection and starts no server.
- Wrap each function the code calls on its own that reaches the outside (loading a profile, a retrieval) with \`tool()\`, and give it a fake.
- Add a sandbox entry in its own file that builds the agent inside each run: \`serve(async ({ input, params }) => (await createAgent(deps(params))).reply(input))\`.

## 2. Run \`ratel init\`

Run it in the agent's folder. It writes \`ratel.yaml\`: the entry, the input example, the params, the tools and the names of the secrets the agent reads.

## 3. Run \`ratel doctor\`

Fix what it reports and run it again until it passes.

## 4. A person sets the secrets

\`ratel.yaml\` names each secret the agent reads, such as \`OPENAI_API_KEY\`. Tell the person which names to set and where: the Secrets section of the sandbox in the console, or Project secrets below the table of the Sandboxes page. Never ask for a value, never put one in a tool call, a file or a message, and never print one. \`sandbox_get_version\` shows each declared secret as \`sandbox\`, \`project\` or \`missing\`.

## 5. Run \`ratel push\`

It builds the image and uploads it as a new version. Wait until \`sandbox_list\` shows a ready version, read how to call it with \`sandbox_get_version\`, and try one input with \`sandbox_run\`.

## 6. Build a dataset from recent traces

Find real turns with \`list_traces\`. Create a fixed dataset with \`evals_create_dataset\` and add each turn with \`evals_add_dataset_row\` (its turnId). Or create a query dataset (kind "last_traces") and check what it reads with \`evals_preview_dataset\`. Copying a turn needs content reading turned on in project Settings, and an API key needs the content permission.

## 7. Create the eval

Pick scorers with \`evals_list_scorers\`, then call \`evals_create\` with the sandbox, the dataset and the scorers.

## 8. Start the first run

Call \`evals_start_run\` with the eval, then \`evals_get_run\` with its runId. Call \`evals_get_run\` again while the state is running.

## 9. Pin the baseline

When the run is complete and its scores are right, pin it with \`evals_pin_baseline\`.

## 10. After a change

Push the changed agent with \`ratel push\`, start a run with \`evals_start_run\`, and compare it with the baseline with \`evals_compare\`. Pin the new run only when it becomes the new reference.

When a tool result has \`personStep\`, relay that sentence to the person with its \`consoleUrl\`: only they can do it.
`;
