"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { Input } from "@ratel/design-system/input";
import { toast } from "@ratel/design-system/toast";
import { ExternalLink, FolderGit2, GitBranch, GitFork } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { linkRepositoryAction } from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";
import { BuildBranchLine } from "@/components/console/repositories/BuildBranchLine";
import {
  type WizardGoal,
  wizardHref,
  type wizardTrail,
} from "@/lib/console/sandboxes/create-wizard";
import { foundLine } from "@/lib/console/sandboxes/entry-words";
import type { TargetRepository } from "@/lib/views/eval-targets/targets";
import { ChoiceList } from "./ChoiceList";
import { WizardFrame } from "./WizardFrame";

export type WizardRepository = {
  repositoryId: number;
  fullName: string;
  defaultBranch: string;
  /** What Ratel found in it, when the project links it. Null: not linked yet. */
  found: TargetRepository | null;
};

/**
 * The side step that adds a repository to the list of the first step. The linked ones come first,
 * with what Ratel found in them. A repository that is not linked is linked (the link queues the
 * detection), and then the first step shows that repository. With no GitHub connection (`connectUrl`), the step connects GitHub first, and GitHub comes back to this step.
 */
export function RepositoryStep(props: {
  projectId: string;
  trail: ReturnType<typeof wizardTrail>;
  goal: WizardGoal;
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
        line="Install the GitHub App on the repositories that hold your agents and MCP servers."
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
          GitHub brings you back to this step. Then choose a repository.
        </p>
      </WizardFrame>
    );
  }
  return <RepositoryChoice {...props} />;
}

function RepositoryChoice({
  projectId,
  trail,
  goal,
  repositories,
  selected,
  manageUrl,
  canWrite,
}: {
  projectId: string;
  trail: ReturnType<typeof wizardTrail>;
  goal: WizardGoal;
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

  function open() {
    if (!picked) return;
    // Loading until the next page is on screen.
    startTransition(async () => {
      if (!picked.found) {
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
            goal,
            repo: picked.repositoryId,
            since: picked.found ? null : Date.now(),
          }),
        ),
      );
    });
  }

  return (
    <WizardFrame
      trail={trail}
      title="Add a repository"
      line="Ratel reads its default branch and looks for agents and MCP servers."
      footer={
        <>
          {manageUrl ? (
            <Button onClick={() => window.location.assign(manageUrl)}>Manage GitHub access</Button>
          ) : null}
          <Button
            variant="primary"
            disabled={!picked || (picked.found === null && !canWrite)}
            loading={busy}
            onClick={open}
          >
            {picked?.found ? "Show what Ratel found" : "Link the repository"}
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
            meta: repository.found ? (
              foundText(repository.found)
            ) : (
              <span className="inline-flex items-center gap-1">
                <GitBranch aria-hidden className="size-3" />
                {repository.defaultBranch}
              </span>
            ),
            aside: (
              <>
                {repository.found ? <Badge tone="neutral">Linked</Badge> : null}
                <a
                  href={`https://github.com/${repository.fullName}`}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Open ${repository.fullName} on GitHub`}
                  className="rounded-md p-1 text-fg-subtle outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
                >
                  <ExternalLink aria-hidden className="size-4" />
                </a>
              </>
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

function foundText(found: TargetRepository): string {
  if (found.agents + found.servers > 0 || found.reading === "done") return foundLine(found);
  return found.reading === "running"
    ? "Ratel reads the code now"
    : "Ratel did not finish reading the code";
}
