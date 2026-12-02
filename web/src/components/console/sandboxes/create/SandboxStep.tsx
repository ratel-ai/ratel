"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { CodeBlock } from "@ratel/design-system/code";
import { toast } from "@ratel/design-system/toast";
import { Box, Cloud, Container, GitPullRequest, KeyRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import {
  openSetupPullRequestAction,
  provisionCiKeyAction,
  setRatelCloudSimulatedAction,
  setSandboxPathAction,
} from "@/app/(repositories)/project/[projectId]/settings/repositories/actions";
import {
  type SandboxChoice,
  sandboxOptions,
  type WizardChoices,
  wizardHref,
  type wizardTrail,
} from "@/lib/console/sandboxes/create-wizard";
import {
  RATEL_CLOUD_CONSENT_WORDS as CLOUD_WORDS,
  simulatedOptionLine,
  SANDBOX_STEP_WORDS as WORDS,
} from "@/lib/console/sandboxes/entry-words";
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
 * `Your image`: the agent's CI pushes its Dockerfile. Only under it, the `Set up your CI` block:
 * the `RATEL_API_KEY` secret of GitHub Actions and the workflow pull request.
 * Without a builder (`builderAvailable` false) only `Your image` can be picked: `Simulated` is a
 * disabled row that says it is part of Ratel Cloud, with no action of its own. An open-source
 * install with a Ratel Cloud key whose project has not turned it on (`ratelCloud`) offers
 * `Simulated` with what goes to Ratel Cloud and one button, `Turn on Ratel Cloud for this project`.
 */
export function SandboxStep({
  projectId,
  trail,
  choices,
  agent,
  repository,
  canWrite,
  builderAvailable,
  ratelCloud = null,
}: {
  projectId: string;
  trail: ReturnType<typeof wizardTrail>;
  choices: WizardChoices;
  agent: WizardSandboxAgent;
  repository: WizardSandboxRepository;
  canWrite: boolean;
  builderAvailable: boolean;
  /** Set when the project must turn Ratel Cloud on before a simulated build: what goes there. */
  ratelCloud?: { disclosure: string } | null;
}) {
  const router = useRouter();
  const options = sandboxOptions(agent.proposedPath, builderAvailable, ratelCloud !== null);
  const [picked, setPath] = useState<SandboxChoice>(
    choices.path && options.paths.includes(choices.path) ? choices.path : options.proposed,
  );
  // After a refresh (Ratel Cloud turned on) a path may no longer be offered.
  const path = options.paths.includes(picked) ? picked : options.proposed;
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

  async function provisionKey() {
    const result = await run("key", () => provisionCiKeyAction(projectId, repository.repositoryId));
    if (result.ok) setKeySet(true);
  }

  async function turnOnRatelCloud() {
    const result = await run("cloud", () => setRatelCloudSimulatedAction(projectId, true));
    if (result.ok) router.refresh();
  }

  const needsConsent = options.needsConsent.includes(path);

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
        <Button
          variant="primary"
          disabled={!canWrite || needsConsent}
          loading={pending === "path"}
          onClick={next}
        >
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
            meta: simulatedOptionLine(builderAvailable, ratelCloud !== null),
            aside: options.proposed === "simulated" ? proposed : null,
            disabled: options.disabled.includes("simulated"),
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
        ].filter(
          (choice) =>
            options.paths.includes(choice.value) || options.disabled.includes(choice.value),
        )}
      />
      {needsConsent && ratelCloud ? (
        <section aria-labelledby="sandbox-cloud" className="flex flex-col gap-3">
          <div className="flex flex-col gap-0.5">
            <h3 id="sandbox-cloud" className="text-ui font-medium text-fg">
              {CLOUD_WORDS.heading}
            </h3>
            <p className="text-ui text-fg-muted">{ratelCloud.disclosure}</p>
          </div>
          <div>
            <Button
              size="sm"
              disabled={!canWrite}
              loading={pending === "cloud"}
              onClick={turnOnRatelCloud}
            >
              <Cloud aria-hidden />
              {CLOUD_WORDS.turnOn}
            </Button>
          </div>
        </section>
      ) : null}
      {path === "image" ? (
        <section aria-labelledby="sandbox-ci" className="flex flex-col gap-3">
          <div className="flex flex-col gap-0.5">
            <h3 id="sandbox-ci" className="text-ui font-medium text-fg">
              {WORDS.ciHeading}
            </h3>
            <p className="text-ui text-fg-muted">{WORDS.ciLine}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {keySet ? (
              <span className="flex items-center gap-2 text-ui text-fg">
                <KeyRound aria-hidden className="size-4 text-fg-subtle" />
                {WORDS.keySet}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!canWrite || !repository.installed}
                  loading={pending === "key"}
                  onClick={provisionKey}
                >
                  {WORDS.rotateKey}
                </Button>
              </span>
            ) : (
              <Button
                size="sm"
                disabled={!canWrite || !repository.installed}
                loading={pending === "key"}
                onClick={provisionKey}
              >
                <KeyRound aria-hidden />
                {WORDS.addKey}
              </Button>
            )}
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
              {pullRequest ? WORDS.updateWorkflow : WORDS.openWorkflow}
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
        </section>
      ) : null}
    </WizardFrame>
  );
}
