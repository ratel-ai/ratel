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
  refund_order: { mode: simulated }
secrets: [OPENAI_API_KEY]`;

const DOCKERFILE = `FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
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

/** The three steps of the dialog, with the address of this server and the project name. */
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
    <Steps
      label="Make a sandbox"
      steps={[
        {
          id: "ratel-yaml",
          state: "current",
          title: (
            <>
              Add <code className="font-mono">ratel.yaml</code> to the folder of your agent
            </>
          ),
          description:
            "Its name is the name of the sandbox. It declares the input, the params, the tools and the secret names.",
          children: <CodeBlock samples={[{ label: "ratel.yaml", code: RATEL_YAML }]} />,
        },
        {
          id: "dockerfile",
          state: "todo",
          title: "Add a Dockerfile next to it",
          description: "Ratel builds the image from it and starts your agent with its command.",
          children: <CodeBlock samples={[{ label: "Dockerfile", code: DOCKERFILE }]} />,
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
  );
}
