/**
 * The one setup prompt that Ratel hands to a customer's coding agent, in three variants:
 *
 * - `push`: the New sandbox dialog ("Copy this prompt for your agent"). The agent makes the
 *   agent of this repository a sandbox, checks it and pushes it from the shell.
 * - `repository`: a linked GitHub repository whose agent ships its own image (`setupPromptFor`,
 *   shown by repository setup and returned by `repository_setup_status`). The agent sets up the
 *   folder, adds the workflow that pushes each commit, and opens a pull request.
 * - `traces`: the onboarding's "is ready" step. The agent wires the app's traces to the project
 *   and checks the first one. With a `connectCode`, its first step is `ratel connect`, which saves
 *   the project key in the app's .env without anyone seeing it; without one, the person sets
 *   `RATEL_API_KEY` themself.
 *
 * `push` and `repository` share the same steps: `ratel init`, the adapter of the framework, the
 * fakes, ratel.yaml and `ratel doctor`. Only the start and the end differ. The adapters come from
 * framework-adapters.ts, the list the dialog links. `traces` reuses the snippets of the onboarding's
 * Human view (lib/console/onboarding/quickstart.ts), so the agent and the person wire the same code.
 *
 * Pure, so what we tell someone's agent is reviewable and tested (setup-prompt.test.ts). It never
 * carries a key or a secret value: the agent reads `RATEL_API_KEY` from the environment (or the
 * workflow reads it from the secrets of the repository), and secret values go in the Secrets of
 * the sandbox on Ratel.
 */

import {
  buildQuickstart,
  QUICKSTART_CAPTURE_ENV,
  QUICKSTART_CAPTURE_MODE,
  QUICKSTART_KEY_ENV,
} from "@/lib/console/onboarding/quickstart";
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
  /**
   * A single-use code that `ratel connect` trades for a key that can push. Left out when absent or
   * when it holds a character that could break out of its shell command.
   */
  connectCode?: string;
}

export interface TracesPromptTarget extends SandboxPromptTarget {
  /** Project slug, the OTel `service.name` its traces group under. */
  serviceName: string;
  /** Absolute OTLP traces URL for this deployment. */
  endpoint: string;
  /** Whether the person asked for content capture on the page. */
  captureContent?: boolean;
  /**
   * A single-use code that `ratel connect` trades for the project key. Left out when absent or
   * when it holds a character that could break out of its shell command.
   */
  connectCode?: string;
}

export type SetupPromptTarget =
  | ({ variant: "push" } & SandboxPromptTarget)
  | ({ variant: "traces" } & TracesPromptTarget)
  | {
      variant: "repository";
      /** The folder of the agent, from the root of the repository ("." for the root). */
      folder: string;
    };

/** The characters of a folder that the repository prompt may hold in its shell commands. */
const SAFE_FOLDER = /^[A-Za-z0-9._/ -]+$/;

/** The characters of a connect code that the traces prompt may hold in its shell commands. */
const SAFE_CONNECT_CODE = /^[A-Za-z0-9-]{1,64}$/;

/** Where an agent reads how to integrate Ratel; it links the SDKs' own llms.txt. */
export const RATEL_LLMS_TXT_URL = "https://github.com/ratel-ai/ratel/blob/main/llms.txt";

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

/**
 * Puts the Ratel lines of .env in the environment without running .env as shell code and without
 * printing anything.
 */
export const LOAD_PUSH_KEY = "export $(grep -E '^RATEL_(API_KEY|BASE_URL)=' .env | xargs)";

/**
 * Where the push key comes from: with a code, `ratel connect` saves it in .env and push loads .env
 * without printing it; without one, the person sets RATEL_API_KEY themself.
 */
function pushKeyLine(base: string, connectCode: string | undefined): string {
  const code = connectCode && SAFE_CONNECT_CODE.test(connectCode) ? connectCode : null;
  if (!code) {
    return "- API key: the RATEL_API_KEY environment variable, a key of this project with only the scopes Read sandboxes (sandboxes:read) and Push sandboxes (sandboxes:write). I set it myself. Never ask me to paste the key into this chat, never write it in a file, never commit it.";
  }
  return `- API key: run \`npx @ratel-ai/cli connect --code ${code} --url ${base}\` first, in the folder of the agent. It saves a key of this project that can push as RATEL_API_KEY in .env, makes sure .env is git-ignored, and prints no key. The code works once. Load it with \`${LOAD_PUSH_KEY}\` in the same shell command as doctor and as push (an export does not outlive one command). Never read or print .env, never echo $RATEL_API_KEY, never commit .env, and never ask me to paste the key into this chat.`;
}

function pushPrompt(target: SandboxPromptTarget): string {
  const base = target.ratelUrl.replace(/\/+$/, "");
  const sandboxes = `${base}/project/${target.projectId}/sandboxes`;
  return [
    `Make the AI agent of this repository a sandbox of the Ratel project ${quoted(target.projectName)}, so Ratel can run it for evals.`,
    "",
    "## What you need",
    "",
    `- Server: run \`export RATEL_BASE_URL=${base}/api/v1\` (with /api/v1) in the shell before doctor and push.`,
    pushKeyLine(base, target.connectCode),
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

/** A snippet as the body of a numbered step: indented three spaces, in a fence. */
function fenced(lang: string, code: string): string[] {
  return [
    `   \`\`\`${lang}`,
    ...code.split("\n").map((line) => (line === "" ? "" : `   ${line}`)),
    "   ```",
  ];
}

function captureStep(captureContent: boolean): string {
  return captureContent
    ? `Content capture is on. Set ${QUICKSTART_CAPTURE_ENV}=${QUICKSTART_CAPTURE_MODE} where the app runs. That variable only reaches OpenTelemetry's GenAI instrumentations: when the framework decides capture itself, switch it on there too (Eve: its tracePolicy; Vercel AI SDK: recordInputs and recordOutputs in experimental_telemetry).`
    : "Content capture is off. Do not switch on message content capture: Ratel reads runtime metadata only (what the agent searched for, which tools it was shown and ran).";
}

function tracesPrompt(target: TracesPromptTarget): string {
  const { projectName, serviceName, endpoint, captureContent = false } = target;
  const base = target.ratelUrl.replace(/\/+$/, "");
  const tracesUrl = `${base}/project/${encodeURIComponent(target.projectId)}/traces`;
  const code =
    target.connectCode && SAFE_CONNECT_CODE.test(target.connectCode) ? target.connectCode : null;
  const snippetTarget = { endpoint, serviceName, captureContent };
  const nodeSdk = buildQuickstart("typescript", snippetTarget);
  const python = buildQuickstart("python", snippetTarget);
  const otel = buildQuickstart("otel", snippetTarget);
  // The processor alone needs everything the NodeSDK path installs but the NodeSDK.
  const processorInstall = (nodeSdk.install ?? "").replace(" @opentelemetry/sdk-node", "");
  const processor = `new RatelSpanProcessor({ endpoint: ${quoted(endpoint)} })`;
  const empty = `{"resourceSpans":[]}`;

  const keyLine = code
    ? `- API key: step 1 saves it as ${QUICKSTART_KEY_ENV} in the app's .env, and nobody sees it. Never read or print .env, never echo $${QUICKSTART_KEY_ENV}, never commit .env, and never ask me to paste the key into this chat.`
    : `- API key: the ${QUICKSTART_KEY_ENV} environment variable. I set it myself. Never ask me to paste the key into this chat, never hard-code it, never commit it. If the app has no ${QUICKSTART_KEY_ENV} entry yet, add an empty \`${QUICKSTART_KEY_ENV}=\` line to the env file it already loads (such as .env.local), make sure that file is git-ignored, and tell me to fill it in.`;

  const steps: string[][] = [
    ...(code
      ? [
          [
            `Run this first, in the app's folder: \`npx @ratel-ai/cli connect --code ${code} --url ${base}\`. It saves the project key as ${QUICKSTART_KEY_ENV} in .env, makes sure .env is git-ignored, and prints no key. The code works once.`,
            `   In a project without Node.js, run \`curl -fsSL ${base}/init.sh | sh -s -- ${code}\` instead.`,
          ],
        ]
      : []),
    [
      "Find where the agent calls its model, and whether the app already starts an OpenTelemetry provider: Next.js with @vercel/otel (registerOTel in instrumentation.ts), Eve (agent/instrumentation/), Mastra (its telemetry or observability config), or a NodeSDK or tracer provider of its own.",
    ],
    [
      "If a provider already exists, add Ratel to it as one more span processor. Do not start a second provider with NodeSDK: two providers compete and spans go missing.",
      `   Install: ${processorInstall} (with the project's package manager).`,
      `   - Next.js with @vercel/otel: registerOTel({ serviceName: ${quoted(serviceName)}, spanProcessors: ["auto", ${processor}] }). Keep "auto" so the exporters already configured stay on.`,
      "   - Eve: create agent/instrumentation/ratel.ts:",
      "     ```ts",
      '     import { RatelSpanProcessor } from "@ratel-ai/sdk/otel";',
      '     import { otelIntegration } from "eve/instrumentation/otel";',
      "",
      "     export default otelIntegration({",
      `       spanProcessors: [${processor}],`,
      "     });",
      "     ```",
      `   - Mastra, or any other provider: add ${processor} to the span processors it is built with.`,
    ],
    [
      "If nothing starts a provider in a Node.js app, start one with NodeSDK as early as the process starts, before the agent's code loads.",
      `   Install: ${nodeSdk.install}`,
      ...fenced("ts", nodeSdk.code),
    ],
    [
      "A Python app: start the OpenTelemetry SDK with an OTLP exporter before the agent's code loads.",
      `   Install: ${python.install}`,
      ...fenced("python", python.code),
      "   Any other language whose app already runs an OpenTelemetry SDK: point its OTLP exporter at Ratel where the app runs.",
      ...fenced("sh", otel.code),
    ],
    [
      "Make sure the model calls emit GenAI spans. Some libraries only trace when asked: with the Vercel AI SDK, pass experimental_telemetry: { isEnabled: true } to each generateText or streamText call.",
    ],
    [captureStep(captureContent)],
    [
      "Verify the first trace:",
      code
        ? "   - Run the agent once with a real request."
        : `   - Run the agent once with a real request, with ${QUICKSTART_KEY_ENV} set.`,
      `   - The trace shows up at ${tracesUrl} within a minute or so. If the Ratel MCP server is connected, get_traces_ingest_diagnostics says what the endpoint has received.`,
      ...(code
        ? [
            "   - Nothing arrives? Make sure the app loads .env when it starts (check how it loads env files, without opening .env). To check the endpoint on its own, this answers 401 when it is reachable:",
            `     curl -sS -o /dev/null -w "%{http_code}\\n" -X POST ${endpoint} -H "Content-Type: application/json" -d '${empty}'`,
          ]
        : [
            "   - Nothing arrives? Check the key and the endpoint on their own (401 means the key is missing or wrong):",
            `     curl -sS -o /dev/null -w "%{http_code}\\n" -X POST ${endpoint} -H "Authorization: Bearer $${QUICKSTART_KEY_ENV}" -H "Content-Type: application/json" -d '${empty}'`,
          ]),
    ],
    [
      "Tell me which files you changed, which path you took (the existing provider, NodeSDK, Python or the OTLP variables), and whether the first trace arrived.",
    ],
  ];

  return [
    `Connect this app's AI agent to Ratel, so its traces reach the Ratel project ${quoted(projectName)}.`,
    "",
    "## What you need",
    "",
    `- Traces endpoint (OTLP over HTTP): ${endpoint}`,
    keyLine,
    `- service.name: ${quoted(serviceName)}. Ratel groups the traces under this name.`,
    '- Package (Node.js): @ratel-ai/sdk. Its RatelSpanProcessor (from "@ratel-ai/sdk/otel") forwards the OpenTelemetry GenAI spans (gen_ai.*, ratel.*) to Ratel and leaves any exporter the app already runs alone.',
    `- Docs for agents: ${RATEL_LLMS_TXT_URL}. Read it when something below does not fit this codebase.`,
    "",
    "## Steps",
    "",
    ...steps.flatMap(([first, ...rest], index) => [`${index + 1}. ${first}`, ...rest]),
  ].join("\n");
}

/**
 * The prompt, as Markdown an agent reads top to bottom. One line per item, unwrapped: the UI
 * soft-wraps it to its own width.
 */
export function setupPrompt(target: SetupPromptTarget): string {
  switch (target.variant) {
    case "push":
      return pushPrompt(target);
    case "traces":
      return tracesPrompt(target);
    case "repository":
      return repositoryPrompt(target.folder);
  }
}

/** The prompt of the New sandbox dialog: the `push` variant. */
export function buildSandboxPrompt(target: SandboxPromptTarget): string {
  return setupPrompt({ variant: "push", ...target });
}

/** The prompt of the onboarding's "is ready" step: the `traces` variant. */
export function buildTracesPrompt(target: TracesPromptTarget): string {
  return setupPrompt({ variant: "traces", ...target });
}

/**
 * The prompt for the agent in `folder` (from the root) of a linked repository: the `repository`
 * variant. Null when the folder holds a character that could break out of its shell command.
 */
export function setupPromptFor(folder: string): string | null {
  if (!SAFE_FOLDER.test(folder)) return null;
  return setupPrompt({ variant: "repository", folder });
}
