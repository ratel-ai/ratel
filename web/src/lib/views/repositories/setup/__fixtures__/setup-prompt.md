# Set up the agent in `{{agent_folder}}` for Ratel

You are a coding agent. Do the steps below in this repository. Change only the files that the steps
name. Do not change the logic of the agent.

The agent is in the folder `{{agent_folder}}`. In these steps, "the folder" is this folder.

## 1. Expose the agent with `serve()`

1. Find the function that runs one turn of the agent. It takes the input and gives the output.
2. Make an entry point file in the folder. In this file, call `serve()` with a run function.
   - TypeScript: `import { serve } from "@ratel-ai/sdk/serve";`. Add `@ratel-ai/sdk` to the
     dependencies.
   - Python: `from ratel_ai.serve import serve`. Add `ratel-ai` to the dependencies.
3. The run function gets `input`, `params`, `tools` and `runId`. It returns the output as JSON.
4. Wrap each tool that writes data or calls an external system with `tool()` of
   `@ratel-ai/sdk/serve` (Python: `ratel_ai.serve.tool`). Give a `fake` to each tool that must not
   run for real in a test.
5. Do not start a server in a different way. `serve()` answers `GET /ratel/health` and
   `POST /ratel/run`. It reads the port from `$PORT`.

## 2. Write the Dockerfile

1. Write `Dockerfile` in the folder, if it does not exist.
2. The image installs the dependencies and starts the entry point of step 1.
3. Do not copy secrets into the image. Do not write an `.env` file into the image.

## 3. Write `ratel.yaml`

1. Write `ratel.yaml` in the folder. Use this shape:

   ```yaml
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
   ```

2. Write the names of the secrets only. Never write a secret value in `ratel.yaml`.
3. Give each tool of step 1 the mode `simulated`. Give a tool the mode `live` only if it reads data
   and writes nothing.

## 4. Add the workflow

1. Run this command from the root of the repository:

   ```sh
   npx @ratel-ai/cli init --ci -f "{{agent_folder}}/ratel.yaml"
   ```

2. The command writes `.github/workflows/ratel.yml`. Do not change its jobs.
3. The workflow reads the secret `RATEL_API_KEY` of the repository. Ratel sets this secret. Do not
   write the key in a file.

## 5. Check the agent

1. Run this command from the root of the repository:

   ```sh
   npx @ratel-ai/cli run --local -f "{{agent_folder}}/ratel.yaml"
   ```

2. The command builds the image, starts it and sends the example input.
3. If the command fails, read the error and the container logs. Fix the cause. Run the command
   again.
4. Stop when the command prints the output of the agent and exits with code 0.

## 6. Open a pull request

1. Put the changes on a new branch.
2. Open a pull request. In its description, write the command of step 5 and its output.
