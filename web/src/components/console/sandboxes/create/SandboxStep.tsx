"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { CodeBlock } from "@ratel/design-system/code";
import { Pending } from "@ratel/design-system/pending";
import { Callout } from "@ratel/design-system/states";
import { toast } from "@ratel/design-system/toast";
import { Box, Cloud, Container, GitPullRequest, Hammer, KeyRound, Workflow } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import {
  openSetupPullRequestAction,
  provisionCiKeyAction,
  setImageSourceAction,
  setRatelCloudSimulatedAction,
  setSandboxPathAction,
} from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";
import { BuildBranchLine } from "@/components/console/repositories/BuildBranchLine";
import {
  buildPageHref,
  type SandboxChoice,
  sandboxOptions,
  type WizardChoices,
  wizardHref,
  type wizardTrail,
} from "@/lib/console/sandboxes/create-wizard";
import {
  RATEL_CLOUD_CONSENT_WORDS as CLOUD_WORDS,
  IMAGE_SOURCE_WORDS,
  simulatedOptionLine,
  UNPREPARED_AGENT_WORDS as UNPREPARED,
  SANDBOX_STEP_WORDS as WORDS,
} from "@/lib/console/sandboxes/entry-words";
import type { ImageSource } from "@/lib/views/repositories/source-build/image-source";
import { ChoiceList } from "./ChoiceList";
import { WizardFrame } from "./WizardFrame";

export type WizardSandboxAgent = {
  id: string;
  name: string;
  dockerfilePath: string | null;
  /** Its `ratel.yaml`. Null: nothing says how to start the agent, so an image of it cannot answer. */
  configPath: string | null;
  proposedPath: SandboxChoice;
  /** The image source to select first: `ratel_build` for an agent with a Dockerfile. */
  proposedImageSource?: ImageSource;
  setupPrompt: string | null;
};

export type WizardSandboxRepository = {
  repositoryId: number;
  fullName: string;
  /** The branch Ratel builds: the repository's default branch. */
  defaultBranch: string;
  installed: boolean;
  ciKeySet: boolean;
  setupPullRequestUrl: string | null;
};

/**
 * Step 2: how the agent's sandbox runs. `Simulated`: Ratel builds it from the code and the traces.
 * `Your image`: the agent's CI pushes its Dockerfile. Only under it, the `Set up your CI` block:
 * the `RATEL_API_KEY` secret of GitHub Actions and the workflow pull request.
 * For an agent with a Dockerfile, `Your image` offers two sources: `Build on Ratel` (the default:
 * no secret, no workflow, the first build starts on Continue and its page opens) and `Build in
 * your CI` (the CI block). With no Dockerfile the step has only the CI block, as before.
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
  inCloud = false,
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
  /** This deployment is Ratel Cloud: with no builder, `Simulated` is not somewhere else. */
  inCloud?: boolean;
}) {
  const router = useRouter();
  const options = sandboxOptions(agent.proposedPath, builderAvailable, ratelCloud !== null);
  const [picked, setPath] = useState<SandboxChoice>(
    choices.path && options.paths.includes(choices.path) ? choices.path : options.proposed,
  );
  // After a refresh (Ratel Cloud turned on) a path may no longer be offered.
  const path = options.paths.includes(picked) ? picked : options.proposed;
  // Which action runs; each one's loading lasts until the refresh or the next page lands.
  const [which, setWhich] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  const pending = busy ? which : null;
  const [keySet, setKeySet] = useState(repository.ciKeySet);
  const [pullRequest, setPullRequest] = useState(repository.setupPullRequestUrl);
  const [source, setSource] = useState<ImageSource>(
    agent.dockerfilePath ? (agent.proposedImageSource ?? "ratel_build") : "ci",
  );
  const ratelBuild = path === "image" && agent.dockerfilePath !== null && source === "ratel_build";

  const unprepared = path === "image" && agent.configPath === null;

  /** Runs `work` as the action `id`, in one transition with what it refreshes or opens. */
  function act(id: string, work: () => Promise<void>) {
    setWhich(id);
    startTransition(work);
  }

  async function run<T extends { ok: boolean }>(action: () => Promise<T>) {
    let result: T;
    try {
      result = await action();
    } catch {
      // A throw (the network, an outage) must not reach the error boundary, where a transition
      // shows its error.
      toast({ title: "That did not work", description: "Try again in a moment.", tone: "danger" });
      return { ok: false } as T;
    }
    if (!result.ok) {
      const error = (result as { error?: string }).error;
      toast({ title: "That did not work", description: error, tone: "danger" });
    }
    return result;
  }

  function provisionKey() {
    act("key", async () => {
      const result = await run(() => provisionCiKeyAction(projectId, repository.repositoryId));
      if (result.ok) setKeySet(true);
    });
  }

  function turnOnRatelCloud() {
    act("cloud", async () => {
      const result = await run(() => setRatelCloudSimulatedAction(projectId, true));
      if (result.ok) startTransition(() => router.refresh());
    });
  }

  const needsConsent = options.needsConsent.includes(path);

  function next() {
    act("path", async () => {
      if (path === "image" && agent.dockerfilePath) {
        const result = await run(() => setImageSourceAction(projectId, agent.id, source));
        if (!result.ok) return;
        if (source === "ratel_build" && "buildId" in result && result.buildId) {
          const buildId = result.buildId;
          startTransition(() => router.push(buildPageHref(projectId, buildId)));
          return;
        }
      } else if (path === "image") {
        const result = await run(() => setSandboxPathAction(projectId, agent.id, "image"));
        if (!result.ok) return;
      }
      startTransition(() =>
        router.push(
          wizardHref(projectId, "build", { ...choices, agent: agent.id, path, since: null }),
        ),
      );
    });
  }

  const setupPrompt = agent.setupPrompt ? (
    <CodeBlock
      caption={unprepared ? UNPREPARED.prompt : "Or give this prompt to your coding agent"}
      samples={[{ label: "Prompt", code: agent.setupPrompt }]}
      wrap
      className="max-h-64 overflow-y-auto"
    />
  ) : null;
  const proposed = <Badge tone="info">Proposed</Badge>;
  return (
    <WizardFrame
      trail={trail}
      title={`Choose the sandbox of ${agent.name}`}
      line="Ratel proposes one from the code."
      footer={
        <>
          <Pending when={pending === "path"} reach="page" />
          <Button
            variant={unprepared ? "secondary" : "primary"}
            disabled={!canWrite || needsConsent}
            loading={pending === "path"}
            onClick={next}
          >
            {ratelBuild
              ? unprepared
                ? UNPREPARED.buildAnyway
                : IMAGE_SOURCE_WORDS.startBuild
              : "Continue"}
          </Button>
        </>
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
            meta: simulatedOptionLine(builderAvailable, ratelCloud !== null, inCloud),
            aside: options.proposed === "simulated" ? proposed : null,
            disabled: options.disabled.includes("simulated"),
          },
          {
            value: "image" as const,
            icon: <Container aria-hidden strokeWidth={1.5} />,
            title: "Your image",
            meta: agent.dockerfilePath
              ? `The image of ${agent.dockerfilePath}.`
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
      {unprepared ? (
        <section aria-label={UNPREPARED.title} className="flex flex-col gap-3">
          <Callout tone="warning" title={UNPREPARED.title}>
            {UNPREPARED.why(agent.dockerfilePath)} {UNPREPARED.next}
          </Callout>
          {setupPrompt}
        </section>
      ) : null}
      {path === "image" && agent.dockerfilePath ? (
        <section aria-labelledby="sandbox-source" className="flex flex-col gap-3">
          <h3 id="sandbox-source" className="text-ui font-medium text-fg">
            {IMAGE_SOURCE_WORDS.heading}
          </h3>
          <ChoiceList
            label={IMAGE_SOURCE_WORDS.heading}
            value={source}
            onChange={(value) => setSource(value as ImageSource)}
            choices={[
              {
                value: "ratel_build",
                icon: <Hammer aria-hidden strokeWidth={1.5} />,
                title: IMAGE_SOURCE_WORDS.ratelBuild,
                meta: IMAGE_SOURCE_WORDS.ratelBuildLine(agent.dockerfilePath),
              },
              {
                value: "ci",
                icon: <Workflow aria-hidden strokeWidth={1.5} />,
                title: IMAGE_SOURCE_WORDS.ci,
                meta: IMAGE_SOURCE_WORDS.ciLine,
              },
            ]}
          />
        </section>
      ) : null}
      {path === "simulated" || ratelBuild ? (
        <BuildBranchLine branch={repository.defaultBranch} builds />
      ) : null}
      {path === "image" && !ratelBuild ? (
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
              onClick={() =>
                act("pr", async () => {
                  const result = await run(() =>
                    openSetupPullRequestAction(projectId, repository.repositoryId),
                  );
                  if (result.ok && "pullRequestUrl" in result && result.pullRequestUrl) {
                    setPullRequest(result.pullRequestUrl);
                  }
                })
              }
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
          {unprepared ? null : setupPrompt}
        </section>
      ) : null}
    </WizardFrame>
  );
}
