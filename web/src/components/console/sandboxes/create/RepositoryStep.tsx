"use client";

import { Button } from "@ratel/design-system/button";
import { Input } from "@ratel/design-system/input";
import { toast } from "@ratel/design-system/toast";
import { ExternalLink, FolderGit2, GitBranch, GitFork } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { linkRepositoryAction } from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";
import { BuildBranchLine } from "@/components/console/repositories/BuildBranchLine";
import { wizardHref, type wizardTrail } from "@/lib/console/sandboxes/create-wizard";
import { ChoiceList } from "./ChoiceList";
import { WizardFrame } from "./WizardFrame";

export type WizardRepository = {
  repositoryId: number;
  fullName: string;
  defaultBranch: string;
  linked: boolean;
};

/**
 * Step 1: pick the repository that holds the agent. `Find agents` links it first when the project
 * does not link it yet (the link queues the detection), then opens the Agent step. With no GitHub
 * connection (`connectUrl`), the step connects GitHub first, and GitHub comes back to this step.
 */
export function RepositoryStep(props: {
  projectId: string;
  trail: ReturnType<typeof wizardTrail>;
  repositories: readonly WizardRepository[];
  selected: number | null;
  /** The App's install page, where the person changes which repositories it reaches. */
  manageUrl: string | null;
  /** The App's install page that returns to this step, or null: GitHub is connected. */
  connectUrl?: string | null;
  canWrite: boolean;
}) {
  const { connectUrl = null, trail, canWrite } = props;
  if (connectUrl) {
    return (
      <WizardFrame
        trail={trail}
        title="Connect GitHub"
        line="Install the GitHub App on the repositories that hold your agents."
        footer={
          <Button
            variant="primary"
            disabled={!canWrite}
            onClick={() => window.location.assign(connectUrl)}
          >
            <GitFork aria-hidden />
            Connect GitHub
          </Button>
        }
      >
        <p className="rounded-lg border border-line bg-raised px-4 py-3 text-ui text-fg-muted">
          GitHub brings you back to this step. Then pick the repository of your agent.
        </p>
      </WizardFrame>
    );
  }
  return <RepositoryChoice {...props} />;
}

function RepositoryChoice({
  projectId,
  trail,
  repositories,
  selected,
  manageUrl,
  canWrite,
}: {
  projectId: string;
  trail: ReturnType<typeof wizardTrail>;
  repositories: readonly WizardRepository[];
  selected: number | null;
  /** The App's install page, where the person changes which repositories it reaches. */
  manageUrl: string | null;
  canWrite: boolean;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [choice, setChoice] = useState<number | null>(selected);
  const [busy, startTransition] = useTransition();
  const shown = repositories.filter((repository) =>
    repository.fullName.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const picked = repositories.find((repository) => repository.repositoryId === choice);

  function findAgents() {
    if (!picked) return;
    // Loading until the next page is on screen.
    startTransition(async () => {
      if (!picked.linked) {
        // An action that throws (the network, an outage) must not reach the error boundary: a
        // transition shows its error there.
        const result = await linkRepositoryAction(projectId, picked.repositoryId).catch(() => ({
          ok: false as const,
          error: "Try again in a moment.",
        }));
        if (!result.ok) {
          toast({
            title: "Couldn't link the repository",
            description: result.error,
            tone: "danger",
          });
          return;
        }
      }
      startTransition(() =>
        router.push(
          wizardHref(projectId, "agent", {
            repo: picked.repositoryId,
            since: picked.linked ? null : Date.now(),
          }),
        ),
      );
    });
  }

  return (
    <WizardFrame
      trail={trail}
      title="Choose a repository"
      line="Ratel looks for agents on its default branch."
      footer={
        <>
          {manageUrl ? (
            <Button onClick={() => window.location.assign(manageUrl)}>Manage GitHub access</Button>
          ) : null}
          <Button
            variant="primary"
            disabled={!picked || !canWrite}
            loading={busy}
            onClick={findAgents}
          >
            Find agents
          </Button>
        </>
      }
    >
      <Input
        type="search"
        aria-label="Search repositories"
        placeholder="Search repositories"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {shown.length > 0 ? (
        <ChoiceList
          label="Repositories"
          className="max-h-[26rem] overflow-y-auto"
          value={choice === null ? null : String(choice)}
          onChange={(value) => setChoice(Number(value))}
          choices={shown.map((repository) => ({
            value: String(repository.repositoryId),
            icon: <FolderGit2 aria-hidden strokeWidth={1.5} />,
            title: <span translate="no">{repository.fullName}</span>,
            meta: (
              <span className="inline-flex items-center gap-1">
                <GitBranch aria-hidden className="size-3" />
                {repository.defaultBranch}
              </span>
            ),
            aside: (
              <a
                href={`https://github.com/${repository.fullName}`}
                target="_blank"
                rel="noreferrer"
                aria-label={`Open ${repository.fullName} on GitHub`}
                className="rounded-md p-1 text-fg-subtle outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
              >
                <ExternalLink aria-hidden className="size-4" />
              </a>
            ),
          }))}
        />
      ) : (
        <p className="rounded-lg border border-line bg-raised px-4 py-3 text-ui text-fg-muted">
          {repositories.length === 0
            ? "The GitHub App reaches no repository yet. Add one with Manage GitHub access."
            : "No repository matches."}
        </p>
      )}
      {picked ? <BuildBranchLine branch={picked.defaultBranch} builds={false} /> : null}
    </WizardFrame>
  );
}
