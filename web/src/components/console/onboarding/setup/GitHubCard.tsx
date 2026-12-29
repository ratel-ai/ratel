"use client";

import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { DotLoader } from "@ratel/design-system/dot-matrix";
import { SplitCardEvidence } from "@ratel/design-system/split-card";
import { toast } from "@ratel/design-system/toast";
import { FolderGit2, GitPullRequest, ScanSearch } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { linkRepositoryAction } from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";
import { GitHubLogo } from "@/components/console/onboarding/flow/steps/brand-logos";
import { AccountRow } from "@/components/console/onboarding/flow/steps/panel-parts";
import type { GitHubPanel } from "@/lib/console/onboarding/flow/panels";
import { useOnboardingCard } from "@/lib/contracts/onboarding-card";
import { SETUP_BODY, SetupRow, SetupRows, SetupSkeleton } from "./parts";
import { SetupCardActions, SetupCardFrame, type SetupCardView } from "./SetupCardFrame";

export type GitHubSetup = {
  view: GitHubPanel;
  /** The App's install link, back to the Overview; null when it cannot be made. */
  installUrl: string | null;
  account: { login: string; kind: string | null } | null;
  /** Settings › Repositories: the way on when GitHub does not answer. */
  repositoriesHref: string;
};

/**
 * Connect GitHub: what Ratel reads and what it can do, then, back from GitHub, the account and the
 * repositories to link. The step is done with a repository linked; the agents in it are found in
 * the background.
 */
export function GitHubCard({
  projectId,
  card,
  setup,
}: {
  projectId: string;
  card: SetupCardView;
  /** Null while it loads. */
  setup: GitHubSetup | null;
}) {
  const picking = setup?.view.kind === "pick";
  return (
    <SetupCardFrame
      projectId={projectId}
      card={
        picking
          ? {
              ...card,
              words: {
                ...card.words,
                title: "Link a repository",
                text: "GitHub is connected. Pick the repository where your agent lives.",
              },
            }
          : card
      }
      actions={
        <SetupCardActions words={card.words}>
          <Primary setup={setup} />
        </SetupCardActions>
      }
      evidence={
        <SplitCardEvidence
          icon={<GitHubLogo />}
          title={picking ? "Your repositories" : "What I do with your code"}
          footer={
            <p className="min-w-0 flex-1 text-pretty">
              {picking
                ? "I look for your agents in it as soon as you link it."
                : "You choose the repositories on GitHub. You can remove them at any time."}
            </p>
          }
        >
          <div className={cn("flex flex-col justify-center", SETUP_BODY)}>
            {picking ? <Repositories projectId={projectId} setup={setup} /> : <WhatItDoes />}
          </div>
        </SplitCardEvidence>
      }
    />
  );
}

/** What the App's permissions are for (`GITHUB_APP_PERMISSIONS`, docs/github-repositories.md). */
function WhatItDoes() {
  return (
    <SetupRows label="What Ratel does with your code">
      <SetupRow
        icon={<ScanSearch strokeWidth={1.5} />}
        name="I read the code"
        detail="To find your agents, their prompts and their tools."
      />
      <SetupRow
        icon={<GitPullRequest strokeWidth={1.5} />}
        name="I open pull requests"
        detail="Only when you ask for one. You review and merge it."
      />
      <SetupRow
        icon={<FolderGit2 strokeWidth={1.5} />}
        name="I link each run to its commit"
        detail="You see which change made a run better or worse."
      />
    </SetupRows>
  );
}

function Primary({ setup }: { setup: GitHubSetup | null }) {
  const { acted } = useOnboardingCard();
  const [leaving, setLeaving] = useState(false);
  if (setup?.view.kind === "pick") {
    // The rows have the action: this is the way to a repository that GitHub does not show yet.
    return setup.installUrl ? (
      <Button className="rounded-full" onClick={() => leave(setup.installUrl, setLeaving)}>
        Add on GitHub
      </Button>
    ) : null;
  }
  if (setup && !setup.installUrl) {
    return (
      <Link
        href={setup.repositoriesHref}
        className={cn(buttonVariants({ variant: "primary" }), "rounded-full")}
      >
        Open the settings
      </Link>
    );
  }
  return (
    <Button
      variant="primary"
      className="rounded-full"
      disabled={!setup}
      loading={leaving}
      onClick={() => {
        acted();
        leave(setup?.installUrl ?? null, setLeaving);
      }}
    >
      Connect GitHub
    </Button>
  );
}

function leave(url: string | null, busy: (leaving: boolean) => void) {
  if (!url) return;
  busy(true);
  window.location.assign(url);
}

function Repositories({ projectId, setup }: { projectId: string; setup: GitHubSetup | null }) {
  const { refresh, acted, busy } = useOnboardingCard();
  const [linking, setLinking] = useState<number | null>(null);
  const repositories = setup?.view.kind === "pick" ? setup.view.repositories : [];
  const owner = setup?.account?.login;
  const shown = (name: string) =>
    owner && name.startsWith(`${owner}/`) ? name.slice(owner.length + 1) : name;

  async function link({ repositoryId, fullName }: (typeof repositories)[number]) {
    setLinking(repositoryId);
    const result = await linkRepositoryAction(projectId, repositoryId).catch(() => ({
      ok: false as const,
      error: "The network failed. Try again.",
    }));
    if (!result.ok) {
      setLinking(null);
      toast({ title: "Couldn't link the repository", description: result.error, tone: "danger" });
      return;
    }
    acted();
    toast({
      title: `${shown(fullName)} is linked`,
      description: "I look for your agents in its code.",
      tone: "success",
    });
    refresh();
  }

  // Back from GitHub with one repository there is nothing to choose: it is linked at once.
  const justInstalled = useSearchParams().has("installed");
  const started = useRef(false);
  const only = repositories.length === 1 ? repositories[0] : undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for the repository it came back with.
  useEffect(() => {
    if (!justInstalled || !only || started.current) return;
    started.current = true;
    void link(only);
  }, [justInstalled, only]);

  if (!setup) return <SetupSkeleton />;
  return (
    <div className="flex h-full flex-col">
      {setup.account ? (
        <div className="border-b border-line">
          <AccountRow
            avatar={`https://github.com/${encodeURIComponent(setup.account.login)}.png?size=64`}
            name={setup.account.login}
            detail={setup.account.kind === "User" ? "Personal account" : "Organization"}
          />
        </div>
      ) : null}
      {repositories.length === 0 ? (
        <p className="py-4 text-ui text-pretty text-fg-muted">
          GitHub shows no repository to link yet. Add one on GitHub, then come back to this page.
        </p>
      ) : (
        <ul
          aria-label="Repositories to link"
          data-card-scroll
          className="flex max-h-56 flex-col divide-y divide-line overflow-y-auto"
        >
          {repositories.map((repository) => {
            const here = linking === repository.repositoryId;
            return (
              <li key={repository.repositoryId} className="flex min-h-12 items-center gap-3 py-2">
                <FolderGit2
                  aria-hidden
                  strokeWidth={1.5}
                  className="size-4 shrink-0 text-fg-subtle"
                />
                <span
                  translate="no"
                  title={repository.fullName}
                  className="min-w-0 flex-1 truncate text-ui text-fg"
                >
                  {shown(repository.fullName)}
                </span>
                {here ? <DotLoader label="Linking" size="sm" /> : null}
                <Button
                  size="sm"
                  className="rounded-full"
                  disabled={linking !== null || busy}
                  onClick={() => void link(repository)}
                  aria-label={`Link ${repository.fullName}`}
                >
                  Link
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
