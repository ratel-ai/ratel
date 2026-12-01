"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { CodeBlock } from "@ratel/design-system/code";
import { toast } from "@ratel/design-system/toast";
import { Box, Container, GitPullRequest, KeyRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  openSetupPullRequestAction,
  provisionCiKeyAction,
  setSandboxPathAction,
} from "@/app/(repositories)/project/[projectId]/settings/repositories/actions";
import {
  type SandboxChoice,
  sandboxOptions,
  type WizardChoices,
  wizardHref,
  type wizardTrail,
} from "@/lib/console/sandboxes/create-wizard";
import { ChoiceList } from "./ChoiceList";
import { WizardFrame } from "./WizardFrame";

export type WizardSandboxAgent = {
  id: string;
  name: string;
  dockerfilePath: string | null;
  proposedPath: SandboxChoice;
  setupPrompt: string | null;
};

export type WizardSandboxRepository = {
  repositoryId: number;
  fullName: string;
  installed: boolean;
  ciKeySet: boolean;
  setupPullRequestUrl: string | null;
};

/**
 * Step 3: how the agent's sandbox runs. `Simulated`: Ratel builds it from the code and the traces.
 * `Your image`: the agent's CI pushes its Dockerfile, after the API key secret and the workflow.
 * Without a builder (`builderAvailable` false) only `Your image` is offered, with one line.
 */
export function SandboxStep({
  projectId,
  trail,
  choices,
  agent,
  repository,
  canWrite,
  builderAvailable,
}: {
  projectId: string;
  trail: ReturnType<typeof wizardTrail>;
  choices: WizardChoices;
  agent: WizardSandboxAgent;
  repository: WizardSandboxRepository;
  canWrite: boolean;
  builderAvailable: boolean;
}) {
  const router = useRouter();
  const options = sandboxOptions(agent.proposedPath, builderAvailable);
  const [path, setPath] = useState<SandboxChoice>(
    choices.path && options.paths.includes(choices.path) ? choices.path : options.proposed,
  );
  const [pending, setPending] = useState<string | null>(null);
  const [keySet, setKeySet] = useState(repository.ciKeySet);
  const [pullRequest, setPullRequest] = useState(repository.setupPullRequestUrl);

  async function run<T extends { ok: boolean }>(id: string, action: () => Promise<T>) {
    setPending(id);
    try {
      const result = await action();
      if (!result.ok) {
        const error = (result as { error?: string }).error;
        toast({ title: "That did not work", description: error, tone: "danger" });
      }
      return result;
    } finally {
      setPending(null);
    }
  }

  async function next() {
    if (path === "image") {
      const result = await run("path", () => setSandboxPathAction(projectId, agent.id, "image"));
      if (!result.ok) return;
    }
    router.push(wizardHref(projectId, "build", { repo: choices.repo, agent: agent.id, path }));
  }

  const proposed = <Badge tone="info">Proposed</Badge>;
  return (
    <WizardFrame
      trail={trail}
      title={`Choose the sandbox of ${agent.name}`}
      line="Ratel proposes one from the code."
      footer={
        <Button variant="primary" disabled={!canWrite} loading={pending === "path"} onClick={next}>
          Continue
        </Button>
      }
    >
      <ChoiceList
        label="Sandbox"
        value={path}
        onChange={(value) => setPath(value as SandboxChoice)}
        choices={[
          {
            value: "simulated" as const,
            icon: <Box aria-hidden strokeWidth={1.5} />,
            title: "Simulated",
            meta: "Ratel builds it from the code and the traces.",
            aside: options.proposed === "simulated" ? proposed : null,
          },
          {
            value: "image" as const,
            icon: <Container aria-hidden strokeWidth={1.5} />,
            title: "Your image",
            meta: agent.dockerfilePath
              ? `Your CI pushes ${agent.dockerfilePath}.`
              : "Your CI pushes an image that you add.",
            aside: options.proposed === "image" && options.paths.length > 1 ? proposed : null,
          },
        ].filter((choice) => options.paths.includes(choice.value))}
      />
      {options.note ? <p className="text-ui text-fg-muted">{options.note}</p> : null}
      {path === "image" ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              disabled={!canWrite || !repository.installed}
              loading={pending === "key"}
              onClick={async () => {
                const result = await run("key", () =>
                  provisionCiKeyAction(projectId, repository.repositoryId),
                );
                if (result.ok) setKeySet(true);
              }}
            >
              <KeyRound aria-hidden />
              {keySet ? "Rotate the API key secret" : "Set the API key secret"}
            </Button>
            <Button
              size="sm"
              disabled={!canWrite || !repository.installed || !keySet}
              loading={pending === "pr"}
              onClick={async () => {
                const result = await run("pr", () =>
                  openSetupPullRequestAction(projectId, repository.repositoryId),
                );
                if (result.ok && "pullRequestUrl" in result && result.pullRequestUrl) {
                  setPullRequest(result.pullRequestUrl);
                }
              }}
            >
              <GitPullRequest aria-hidden />
              {pullRequest ? "Update the pull request" : "Open a pull request with the workflow"}
            </Button>
            {pullRequest ? (
              <a
                href={pullRequest}
                target="_blank"
                rel="noreferrer"
                className="text-ui text-fg-muted underline underline-offset-4 hover:text-fg"
              >
                Open it on GitHub
              </a>
            ) : null}
          </div>
          {agent.setupPrompt ? (
            <CodeBlock
              caption="Or give this prompt to your coding agent"
              samples={[{ label: "Prompt", code: agent.setupPrompt }]}
              wrap
              className="max-h-64 overflow-y-auto"
            />
          ) : null}
        </div>
      ) : null}
    </WizardFrame>
  );
}
