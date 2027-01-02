"use client";

import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { SplitCardEvidence } from "@ratel/design-system/split-card";
import { toast } from "@ratel/design-system/toast";
import { FolderGit2, GitPullRequest, ScanSearch } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { linkRepositoryAction } from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";
import { githubInstallAction } from "@/app/onboarding/actions";
import { GitHubLogo } from "@/components/console/onboarding/flow/steps/brand-logos";
import { AccountRow } from "@/components/console/onboarding/flow/steps/panel-parts";
import type { GitHubPanel } from "@/lib/console/onboarding/flow/panels";
import { useOnboardingCard } from "@/lib/contracts/onboarding-card";
import { SETUP_BODY, SetupRow, SetupRows } from "./parts";
import { SetupCardActions, SetupCardFrame, type SetupCardView } from "./SetupCardFrame";

export type GitHubSetup = {
  view: GitHubPanel;
  /** This install has its GitHub App: the link is made on the click, since it lives for minutes. */
  canInstall: boolean;
  account: { login: string; kind: string | null } | null;
  /** Settings › Repositories: the way on when GitHub does not answer. */
  repositoriesHref: string;
};

type Repository = Extract<GitHubPanel, { kind: "pick" }>["repositories"][number];

/**
 * Connect GitHub: what Ratel reads and what it can do, then, back from GitHub, the account and the
 * repositories to link: one repository with the card's own button, more with one on each row. The
 * step is done with a repository linked; the agents in it are found in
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
  if (setup?.view.kind === "pick") {
    return (
      <PickCard
        projectId={projectId}
        card={card}
        setup={setup}
        repositories={setup.view.repositories}
      />
    );
  }
  return (
    <SetupCardFrame
      projectId={projectId}
      card={card}
      actions={
        <SetupCardActions words={card.words}>
          <Connect setup={setup} />
        </SetupCardActions>
      }
      evidence={
        <SplitCardEvidence
          icon={<GitHubLogo />}
          title="What I do with your code"
          footer={
            <p className="min-w-0 flex-1 text-pretty">
              You choose the repositories on GitHub. You can remove them at any time.
            </p>
          }
        >
          <div className={cn("flex flex-col justify-center", SETUP_BODY)}>
            <WhatItDoes />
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

function Connect({ setup }: { setup: GitHubSetup | null }) {
  const { leaving, leave } = useInstall(setup?.repositoriesHref);
  if (setup && !setup.canInstall) {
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
      onClick={leave}
    >
      Connect GitHub
    </Button>
  );
}

/** Goes to GitHub's page of the App with a fresh link, which comes back to this card. */
function useInstall(settings: string | undefined) {
  const { acted } = useOnboardingCard();
  const router = useRouter();
  const { projectId } = useParams<{ projectId: string }>();
  const [leaving, setLeaving] = useState(false);
  const leave = async () => {
    setLeaving(true);
    acted();
    const link = await githubInstallAction(projectId).catch(() => null);
    if (link?.url) {
      window.location.assign(link.url);
      return;
    }
    setLeaving(false);
    toast({
      title: "GitHub's page could not be opened",
      description: "Try again, or connect GitHub in the settings.",
      tone: "danger",
      ...(settings ? { action: { label: "Settings", onClick: () => router.push(settings) } } : {}),
    });
  };
  return { leaving, leave: () => void leave() };
}

/** GitHub is connected: the repository where the agent lives is the only thing left to say. */
function PickCard({
  projectId,
  card,
  setup,
  repositories,
}: {
  projectId: string;
  card: SetupCardView;
  setup: GitHubSetup;
  repositories: readonly Repository[];
}) {
  const [linking, setLinking] = useState<number | null>(null);
  const only = repositories.length === 1 ? repositories[0] : undefined;
  const owner = setup.account?.login;
  const nameOf = ({ fullName }: Repository) =>
    owner && fullName.startsWith(`${owner}/`) ? fullName.slice(owner.length + 1) : fullName;
  const link = { projectId, linking, setLinking, nameOf };
  return (
    <SetupCardFrame
      projectId={projectId}
      card={{
        ...card,
        words: {
          ...card.words,
          title: "Link a repository",
          text: only
            ? "GitHub is connected. I look for your agents in the repository that you link."
            : "GitHub is connected. Pick the repository where your agent lives.",
        },
      }}
      actions={
        <SetupCardActions words={card.words}>
          {only ? <LinkOnly {...link} repository={only} /> : null}
        </SetupCardActions>
      }
      evidence={
        <SplitCardEvidence
          icon={<GitHubLogo />}
          title="Your repositories"
          footer={
            setup.canInstall ? (
              <p className="min-w-0 flex-1 text-pretty">
                Not in the list? <ChangeAccess settings={setup.repositoriesHref} />
              </p>
            ) : undefined
          }
        >
          <div className={cn("flex flex-col", SETUP_BODY)}>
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
                GitHub shows no repository to link yet.
              </p>
            ) : (
              <ul
                aria-label="Repositories to link"
                data-card-scroll
                className="flex max-h-56 flex-col divide-y divide-line overflow-y-auto"
              >
                {repositories.map((repository) => (
                  <li
                    key={repository.repositoryId}
                    className="flex min-h-12 items-center gap-3 py-2"
                  >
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
                      {nameOf(repository)}
                    </span>
                    {only ? null : <LinkRow {...link} repository={repository} />}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </SplitCardEvidence>
      }
    />
  );
}

/** The App's page on GitHub, where the person picks the repositories that Ratel can read. */
function ChangeAccess({ settings }: { settings: string }) {
  const { leaving, leave } = useInstall(settings);
  return (
    <button
      type="button"
      disabled={leaving}
      onClick={leave}
      className="rounded-sm text-fg underline decoration-line-strong underline-offset-4 outline-none hover:decoration-fg focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-60"
    >
      Change the access on GitHub
    </button>
  );
}

type LinkProps = {
  projectId: string;
  repository: Repository;
  /** The repository that is on its way, for all the buttons. */
  linking: number | null;
  setLinking: (repositoryId: number | null) => void;
  nameOf: (repository: Repository) => string;
};

/** One repository: the card's own button. Back from GitHub nothing is left to choose: it links at once. */
function LinkOnly(props: LinkProps) {
  const { repository, linking, nameOf } = props;
  const { busy } = useOnboardingCard();
  const link = useLink(props);
  const justInstalled = useSearchParams().has("installed");
  const started = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for the repository it came back with.
  useEffect(() => {
    if (!justInstalled || started.current) return;
    started.current = true;
    // One time: the address must not link it again after the person unlinks it.
    const url = new URL(window.location.href);
    url.searchParams.delete("installed");
    window.history.replaceState(null, "", url);
    void link();
  }, [justInstalled]);
  return (
    <Button
      variant="primary"
      className="min-w-0 rounded-full"
      loading={linking !== null || busy}
      onClick={() => void link()}
    >
      <span className="truncate">Link {nameOf(repository)}</span>
    </Button>
  );
}

function LinkRow(props: LinkProps) {
  const { repository, linking } = props;
  const { busy } = useOnboardingCard();
  const link = useLink(props);
  return (
    <Button
      size="sm"
      className="rounded-full"
      loading={linking === repository.repositoryId}
      disabled={linking !== null || busy}
      onClick={() => void link()}
      aria-label={`Link ${repository.fullName}`}
    >
      Link
    </Button>
  );
}

function useLink({ projectId, repository, setLinking, nameOf }: LinkProps) {
  const { refresh, acted } = useOnboardingCard();
  return async () => {
    setLinking(repository.repositoryId);
    const result = await linkRepositoryAction(projectId, repository.repositoryId).catch(() => ({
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
      title: `${nameOf(repository)} is linked`,
      description: "I look for your agents in its code.",
      tone: "success",
    });
    refresh();
  };
}
