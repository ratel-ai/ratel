/**
 * The one setup prompt that Ratel hands to a customer's coding agent, in two variants:
 *
 * - `push`: the New sandbox dialog ("Copy this prompt for your agent"). The agent makes the
 *   agent of this repository a sandbox, checks it and pushes it from the shell.
 * - `repository`: a linked GitHub repository whose agent ships its own image (`setupPromptFor`,
 *   shown by repository setup and returned by `repository_setup_status`). The agent sets up the
 *   folder, adds the workflow that pushes each commit, and opens a pull request.
 *
 * Both share the same steps: `ratel init`, the adapter of the framework, the fakes, ratel.yaml and
 * `ratel doctor`. Only the start and the end differ. The adapters come from framework-adapters.ts,
 * the list the dialog links.
 *
 * Pure, so what we tell someone's agent is reviewable and tested (setup-prompt.test.ts). It never
 * carries a key or a secret value: the agent reads `RATEL_API_KEY` from the environment (or the
 * workflow reads it from the secrets of the repository), and secret values go in the Secrets of
 * the sandbox on Ratel.
 */

import { adaptersOf, EVAL_ENTRY, FAKES_RULE, SANDBOX_ADAPTERS_URL } from "./framework-adapters";

export { SANDBOX_ADAPTERS_URL };
/** The reference of the CLI: init, doctor, push, run. */
export const RATEL_CLI_URL = "https://github.com/ratel-ai/ratel-sdk/tree/main/src/cli/ts";

export interface SandboxPromptTarget {
  /** The display name of the project. */
  projectName: string;
  projectId: string;
  /** The public address of this server, with no trailing slash. */
  ratelUrl: string;
}

export type SetupPromptTarget =
  | ({ variant: "push" } & SandboxPromptTarget)
  | {
      variant: "repository";
      /** The folder of the agent, from the root of the repository ("." for the root). */
      folder: string;
    };

/** The characters of a folder that the repository prompt may hold in its shell commands. */
const SAFE_FOLDER = /^[A-Za-z0-9._/ -]+$/;

/** Quote a value that the person or the deployment chose, so it cannot break out of its sentence. */
function quoted(value: string): string {
  return JSON.stringify(value);
}

/** What the agent must know before the steps, in both variants. */
function contractLines(): string[] {
  return [
    "- The contract: Ratel posts each run to the agent's image (POST /ratel/run on $PORT). Each run sets the mode of each tool: simulated answers from a fake, recorded from results saved from a trace, live runs the tool. An adapter applies the modes, so simulated and recorded tools never run.",
    `- Adapters, one per framework: ${SANDBOX_ADAPTERS_URL}. The CLI: ${RATEL_CLI_URL}. Read the README of the adapter for this framework when something below does not fit.`,
  ];
}

/** "A (pkg), B (pkg) or C (pkg)". */
function listed(names: string[]): string {
  return names.length > 1 ? `${names.slice(0, -1).join(", ")} or ${names.at(-1)}` : names.join("");
}

/** The lines of step 2, one per kind of adapter, from the list the dialog links too. */
function adapterLines(): string[] {
  const ts = adaptersOf("ts").map((a) => `${a.name} (${a.package})`);
  const python = adaptersOf("python").map((a) => `${a.name} (${a.package}, module ${a.module})`);
  return [
    '   - eve: add `ratelSandbox()` from "@ratel-ai/eve/auth" first in the `auth` of agent/channels/eve.ts. The image runs `ratel-eve`. Put the fake answer of each tool in ratel.fakes.json.',
    `   - ${listed(ts)}: ratel.serve.ts calls \`${EVAL_ENTRY.ts}\` from the package of the adapter, with ${FAKES_RULE}. createAgent builds the agent from the model, the clients and the settings it is given: it reads no secret and opens no connection itself or at import.`,
    `   - ${listed(python)}: ratel_entry.py calls \`${EVAL_ENTRY.python}\` from the module of the adapter, with ${FAKES_RULE}. create_agent builds the agent the same way.`,
    '   - Any other Node.js agent: `serve(run)` and `tool(name, { execute, fake })` from "@ratel-ai/sdk/serve".',
    '   - Any other Python agent: a command-mode agent reads one run on stdin and writes {"output": ...} on stdout.',
  ];
}

/** Steps 1 to 5, the same in both variants: init, adapter, fakes, ratel.yaml, doctor. */
function sharedSteps(folder: string): string[] {
  return [
    `1. Run \`npx @ratel-ai/cli init\` in ${folder}. It reads the project and writes what is missing: ratel.yaml, a Dockerfile, ratel.fakes.json for eve, and an entry (ratel.serve.ts or ratel_entry.py) for frameworks that need one. For eve the entry is the ratel-eve command of the Dockerfile. It keeps the files that already exist. Read what it prints under Next, and do each step.`,
    "2. Plug in the adapter of the framework:",
    ...adapterLines(),
    "3. Give each tool with a side effect or a cost (payments, messages, writes, paid APIs) a fake that returns what the real tool would, in the same shape: in ratel.fakes.json for eve (replace each null that init wrote), in `fakes` elsewhere. In ratel.yaml, set a tool to live only for tools that are safe to run for real (read-only ones), and keep the rest simulated.",
    "4. In ratel.yaml, make input.example a real request for this agent (init writes a generic one). List under secrets the names of the variables the agent needs (model keys, API keys), never their values. I set the values on Ratel, in the Secrets of the sandbox.",
    "5. Check it with `npx @ratel-ai/cli doctor`: it runs input.example with every tool simulated, as Ratel's smoke check does. Fix each ✗. Fix each ! too, unless you can say why it is fine: a tool call that fails with no_fake needs a fake. A secret that is not set on this machine is fine: tell me which ones Ratel needs.",
  ];
}

/** The closing lines of both variants: what the agent reports back. */
const REPORT_LINE =
  "- Tell me the names of the secrets to set on Ratel, the tools you set live, and the fakes you wrote.";

function pushPrompt(target: SandboxPromptTarget): string {
  const base = target.ratelUrl.replace(/\/+$/, "");
  const sandboxes = `${base}/project/${target.projectId}/sandboxes`;
  return [
    `Make the AI agent of this repository a sandbox of the Ratel project ${quoted(target.projectName)}, so Ratel can run it for evals.`,
    "",
    "## What you need",
    "",
    `- Server: run \`export RATEL_BASE_URL=${base}/api/v1\` (with /api/v1) in the shell before doctor and push.`,
    "- API key: the RATEL_API_KEY environment variable, a key of this project with only the scopes Read sandboxes (sandboxes:read) and Push sandboxes (sandboxes:write). I set it myself. Never ask me to paste the key into this chat, never write it in a file, never commit it.",
    ...contractLines(),
    "",
    "## Steps",
    "",
    ...sharedSteps("the folder of the agent"),
    "6. Push it with `npx @ratel-ai/cli push`. Do not commit generated files with a secret in them.",
    "",
    "## Done when",
    "",
    `- The push ends with a ready version and the sandbox shows at ${sandboxes}.`,
    REPORT_LINE,
  ].join("\n");
}

function repositoryPrompt(folder: string): string {
  const config = `${folder}/ratel.yaml`;
  return [
    `Set up the AI agent in the folder \`${folder}\` of this repository for Ratel, so each commit becomes a version that Ratel can run for evals.`,
    "",
    "## What you need",
    "",
    "- Change only the files that the steps name. Do not change the logic of the agent.",
    "- API key: the workflow reads the secret RATEL_API_KEY of the repository. Ratel sets this secret. Never ask me for the key, never write it in a file, never commit it.",
    ...contractLines(),
    "",
    "## Steps",
    "",
    ...sharedSteps(`the folder \`${folder}\``),
    "6. Add the workflow. From the root of the repository, run:",
    "",
    "   ```sh",
    `   npx @ratel-ai/cli init --ci -f "${config}"`,
    "   ```",
    "",
    "   It writes .github/workflows/ratel.yml. Do not change its jobs.",
    "7. Check the image. From the root of the repository, run:",
    "",
    "   ```sh",
    `   npx @ratel-ai/cli run --local -f "${config}"`,
    "   ```",
    "",
    "   It builds the image, starts it and sends input.example. If it fails, read the error and the container logs, fix the cause and run it again. Stop when it prints the output of the agent and exits with code 0.",
    "8. Put the changes on a new branch and open a pull request. In its description, write the command of step 7 and its output.",
    "",
    "## Done when",
    "",
    "- The pull request is open and the Ratel check of its commit is green.",
    REPORT_LINE,
  ].join("\n");
}

/**
 * The prompt, as Markdown an agent reads top to bottom. One line per item, unwrapped: the UI
 * soft-wraps it to its own width.
 */
export function setupPrompt(target: SetupPromptTarget): string {
  return target.variant === "push" ? pushPrompt(target) : repositoryPrompt(target.folder);
}

/** The prompt of the New sandbox dialog: the `push` variant. */
export function buildSandboxPrompt(target: SandboxPromptTarget): string {
  return setupPrompt({ variant: "push", ...target });
}

/**
 * The prompt for the agent in `folder` (from the root) of a linked repository: the `repository`
 * variant. Null when the folder holds a character that could break out of its shell command.
 */
export function setupPromptFor(folder: string): string | null {
  if (!SAFE_FOLDER.test(folder)) return null;
  return setupPrompt({ variant: "repository", folder });
}
