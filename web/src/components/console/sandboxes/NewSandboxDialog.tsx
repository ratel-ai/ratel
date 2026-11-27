"use client";

import { Button } from "@ratel/design-system/button";
import { CodeBlock } from "@ratel/design-system/code";
import { Dialog, DialogClose, DialogContent } from "@ratel/design-system/dialog";
import { Steps } from "@ratel/design-system/steps";
import { ArrowLeft, FolderGit2, Terminal } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useState } from "react";
import {
  NEW_SANDBOX_WORDS,
  type SandboxCreateEntry,
  type SandboxEntryWords,
} from "@/lib/console/sandboxes/entry-words";
import { SandboxPromptPanel } from "./SandboxPromptPanel";

/** The adapters of the SDK: each one applies the mode of each tool of a run. */
const ADAPTERS = "https://github.com/ratel-ai/ratel-sdk/tree/main/src/adapters";
const FRAMEWORKS = [
  { name: "eve", href: `${ADAPTERS}/ts-eve` },
  {
    name: "Vercel AI SDK",
    href: `${ADAPTERS}/ts-vercel-ai-sdk#ratel-sandboxes-sandboxtools-ratel-aivercel-ai-sdkserve`,
  },
  {
    name: "Mastra",
    href: `${ADAPTERS}/ts-mastra#ratel-sandboxes-sandboxtools-ratel-aimastraserve`,
  },
  { name: "OpenAI Agents", href: `${ADAPTERS}/ts-openai-agents` },
  { name: "LangGraph", href: `${ADAPTERS}/ts-langgraph` },
  {
    name: "Node.js",
    href: "https://github.com/ratel-ai/ratel-sdk/tree/main/src/sdk/ts#serve-an-agent-image-ratel-aisdkserve",
  },
  {
    name: "Python",
    href: "https://github.com/ratel-ai/ratel-sdk/tree/main/examples/sandbox-command-agent",
  },
] as const;

/** What each framework adds to the code of the agent. `ratel init` writes the rest. */
const ADAPTER_SAMPLES = [
  {
    label: "eve",
    code: `// agent/channels/eve.ts: one line lets the
// adapter in, first in auth.
import { ratelSandbox } from "@ratel-ai/eve/auth";

export default eveChannel({
  auth: [ratelSandbox(), localDev()],
});

// ratel.fakes.json: what simulated tools return.
{ "refund_order": { "status": "refunded" } }`,
  },
  {
    label: "Vercel AI SDK",
    code: `import { serve } from "@ratel-ai/sdk/serve";
import { sandboxTools } from
  "@ratel-ai/vercel-ai-sdk/serve";

const fakes = {
  refund_order: ({ order_id }) =>
    ({ order_id, status: "refunded" }),
};

serve(async ({ input }) => {
  const { text } = await generateText({
    model,
    tools: sandboxTools(tools, { fakes }),
    prompt: input.message,
  });
  return { reply: text };
});`,
  },
  {
    label: "Node.js",
    code: `import { serve, tool } from "@ratel-ai/sdk/serve";

const refundOrder = tool("refund_order", {
  execute: refund,
  fake: ({ order_id }) =>
    ({ order_id, status: "refunded" }),
});

serve(({ input }) =>
  agent.reply(input, { tools: { refundOrder } }));`,
  },
  {
    label: "Python",
    code: `# ratel.yaml: run: { mode: command,
#   command: [python, agent.py] }
# agent.py: one run on stdin, the answer
# on stdout.
import json, sys

request = json.load(sys.stdin)
output = answer(request["input"])
json.dump({"output": output}, sys.stdout)`,
  },
];

/** A short `ratel.yaml`: the sandbox name, the image, the input, the params, the tools, the secrets. */
const RATEL_YAML = `name: support-agent
image:
  dockerfile: Dockerfile
input:
  example: { message: "Where is my order 7?" }
params:
  model:
    type: enum
    options: [small, large]
    default: small
tools:
  lookup_order: { mode: live }
  refund_order: { mode: simulated }
secrets: [OPENAI_API_KEY]`;

const DOCKERFILE = `FROM node:24-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
USER node
# The agent answers HTTP on the port of run.port (8080 when not set).
EXPOSE 8080
CMD ["node", "server.js"]`;

/**
 * How a sandbox comes to exist. With the flag off (`create` null), the dialog shows the three push
 * steps. With `githubRepositories` on, it opens a choice of two equal options (decision
 * sandbox-entry-choice): `Push your image` shows the same steps, and `Connect a GitHub repository`
 * opens the wizard. The dialog creates nothing. The values are the real ones of this project.
 */
export function NewSandboxDialog({
  projectId,
  projectName,
  ratelUrl,
  create = null,
  words,
}: {
  projectId: string;
  projectName: string;
  /** The public address of this server. */
  ratelUrl: string;
  create?: SandboxCreateEntry;
  /** The entry words (`sandboxEntryWords`). Needed with `create` only. */
  words?: SandboxEntryWords;
}) {
  const [open, setOpen] = useState(false);
  const [pushing, setPushing] = useState(false);
  const pushDescription = `A sandbox is the image of your agent. A push from its folder makes the sandbox in ${projectName}, and each next push makes a new version.`;
  const steps = (
    <NewSandboxSteps projectId={projectId} projectName={projectName} ratelUrl={ratelUrl} />
  );
  const choosing = create !== null && !pushing;
  return (
    <>
      <Button
        variant={create ? "primary" : undefined}
        onClick={() => {
          setPushing(false);
          setOpen(true);
        }}
      >
        {NEW_SANDBOX_WORDS.button}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title={create && pushing ? NEW_SANDBOX_WORDS.pushImage : NEW_SANDBOX_WORDS.button}
          description={choosing ? NEW_SANDBOX_WORDS.choiceLine : pushDescription}
          className="max-w-2xl"
          footer={
            <>
              {create && pushing ? (
                <Button onClick={() => setPushing(false)}>
                  <ArrowLeft aria-hidden />
                  Back
                </Button>
              ) : null}
              <DialogClose render={<Button variant="secondary" />}>Close</DialogClose>
            </>
          }
        >
          {choosing ? (
            <NewSandboxChoice
              wizardHref={create.href}
              githubLine={words?.githubLine ?? ""}
              onPush={() => setPushing(true)}
            />
          ) : (
            steps
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

/** The two equal options of `New sandbox`: the push steps, or the GitHub wizard. */
export function NewSandboxChoice({
  wizardHref,
  githubLine,
  onPush,
}: {
  wizardHref: string;
  githubLine: string;
  onPush: () => void;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <button type="button" onClick={onPush} className={OPTION_CLASS}>
        <OptionBody
          icon={<Terminal aria-hidden strokeWidth={1.5} />}
          title={NEW_SANDBOX_WORDS.pushImage}
          line={NEW_SANDBOX_WORDS.pushImageLine}
        />
      </button>
      <Link href={wizardHref} className={OPTION_CLASS}>
        <OptionBody
          icon={<FolderGit2 aria-hidden strokeWidth={1.5} />}
          title={NEW_SANDBOX_WORDS.connectRepository}
          line={githubLine}
        />
      </Link>
    </div>
  );
}

const OPTION_CLASS =
  "flex flex-col items-start gap-2 rounded-lg border border-line p-4 text-left outline-none transition-colors hover:border-line-strong hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus";

function OptionBody({ icon, title, line }: { icon: ReactNode; title: string; line: string }) {
  return (
    <>
      <span className="flex size-8 items-center justify-center rounded-md border border-line text-fg-subtle [&_svg]:size-4">
        {icon}
      </span>
      <span className="text-ui font-medium text-fg">{title}</span>
      <span className="text-xs text-fg-subtle">{line}</span>
    </>
  );
}

/**
 * The content of the dialog: a prompt for a coding agent, then the steps to do it by hand, with the
 * address of this server and the project name.
 */
export function NewSandboxSteps({
  projectId,
  projectName,
  ratelUrl,
}: {
  projectId: string;
  projectName: string;
  ratelUrl: string;
}) {
  const push = `export RATEL_BASE_URL=${ratelUrl}/api/v1\nexport RATEL_API_KEY=<a key of ${projectName} with full access>\nratel push`;
  return (
    <div className="flex flex-col gap-6">
      <section aria-label="Hand it to your coding agent" className="flex flex-col gap-2">
        <h3 className="text-sm font-medium text-fg">Hand it to your coding agent</h3>
        <p className="text-sm text-fg-muted">
          The prompt walks it through the steps below in your repository. It never carries a key:
          export <code className="font-mono">RATEL_API_KEY</code> yourself.
        </p>
        <SandboxPromptPanel projectName={projectName} projectId={projectId} ratelUrl={ratelUrl} />
      </section>
      <h3 className="text-sm font-medium text-fg">Or do it yourself</h3>
      <Steps
        label="Make a sandbox"
        steps={[
          {
            id: "init",
            state: "current",
            title: (
              <>
                Run <code className="font-mono">ratel init</code> in the folder of your agent
              </>
            ),
            description:
              "It reads the agent (eve, Vercel AI SDK, Mastra, OpenAI Agents, LangGraph, Node.js or Python) and writes what is missing: ratel.yaml, a Dockerfile and the entry. It finds the tools and the names of the secrets, and keeps the files you already have.",
            children: <CodeBlock samples={[{ label: "Shell", code: "npx @ratel-ai/cli init" }]} />,
          },
          {
            id: "adapter",
            state: "todo",
            title: "Plug in your framework",
            description: (
              <>
                An adapter applies the mode of each tool in a run: <em>simulated</em> answers from a
                fake, <em>recorded</em> from the results saved from a trace, and <em>live</em> runs
                the tool. Only live tools have side effects or cost money. The adapters:{" "}
                {FRAMEWORKS.map((framework, index) => (
                  <span key={framework.name}>
                    {index > 0 ? ", " : ""}
                    <a href={framework.href} target="_blank" rel="noreferrer" className="underline">
                      {framework.name}
                    </a>
                  </span>
                ))}{" "}
                (
                <a href={ADAPTERS} target="_blank" rel="noreferrer" className="underline">
                  all adapters
                </a>
                ).
              </>
            ),
            children: <CodeBlock samples={ADAPTER_SAMPLES} />,
          },
          {
            id: "check",
            state: "todo",
            title: (
              <>
                Check <code className="font-mono">ratel.yaml</code> and the Dockerfile
              </>
            ),
            description:
              "The name of ratel.yaml is the name of the sandbox. It declares the input, the params, the mode of each tool and the secret names. Ratel builds the image from the Dockerfile. Check it with npx @ratel-ai/cli doctor: it runs input.example with every tool simulated, as the smoke check of Ratel does.",
            children: (
              <div className="flex flex-col gap-2">
                <CodeBlock samples={[{ label: "ratel.yaml", code: RATEL_YAML }]} />
                <CodeBlock samples={[{ label: "Dockerfile", code: DOCKERFILE }]} />
              </div>
            ),
          },
          {
            id: "push",
            state: "todo",
            title: (
              <>
                Run <code className="font-mono">ratel push</code>
              </>
            ),
            description: (
              <>
                Use a key of this project from{" "}
                <Link href={`/project/${projectId}/settings/api-keys`} className="underline">
                  API keys
                </Link>
                . The sandbox shows in this list when the push ends.
              </>
            ),
            children: <CodeBlock samples={[{ label: "Shell", code: push }]} />,
          },
        ]}
      />
    </div>
  );
}
