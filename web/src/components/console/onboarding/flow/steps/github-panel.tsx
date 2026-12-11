"use client";

import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { DotLoader } from "@ratel/design-system/dot-matrix";
import { Callout } from "@ratel/design-system/states";
import { toast } from "@ratel/design-system/toast";
import { Bot, ChevronRight, FolderGit2 } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { linkRepositoryAction } from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";
import type { GitHubPanel } from "@/lib/console/onboarding/flow/panels";
import { paneQuery, plural } from "@/lib/console/repositories/page-model";
import { SUPPORT_SESSION_RESTRICTED_MESSAGE } from "@/lib/platform/support-session-policy";
import { AccountRow, PanelCard, PreviewHeader } from "./panel-parts";

/** How often the panel reads the detection again while it runs. */
const DETECTION_POLL_MS = 4_000;

export function GitHubPanelView({
  projectId,
  organizationName,
  view,
  installUrl,
  repositoriesHref,
  restricted,
  account,
  projectName,
}: {
  projectId: string;
  organizationName: string;
  view: GitHubPanel;
  /** The GitHub account the App is installed on. */
  account?: { login: string; kind: string | null } | null;
  projectName: string;
  /** The App's install link, back to this step; null until the App is set up. */
  installUrl: string | null;
  /** Settings › Repositories of the project. */
  repositoriesHref: string;
  /** Inside an admin support session: nothing is linked. */
  restricted: boolean;
}) {
  const running = view.kind === "detecting" || (view.kind === "agents" && view.detecting);
  useDetectionRefresh(running);
  return (
    <div className="flex flex-col gap-4">
      {restricted ? <Callout tone="info">{SUPPORT_SESSION_RESTRICTED_MESSAGE}</Callout> : null}
      <StepBody
        projectId={projectId}
        organizationName={organizationName}
        view={view}
        installUrl={installUrl}
        repositoriesHref={repositoriesHref}
        restricted={restricted}
        account={account ?? null}
        projectName={projectName}
      />
    </div>
  );
}

function ConnectButton({
  installUrl,
  restricted,
}: {
  installUrl: string | null;
  restricted: boolean;
}) {
  return (
    <Button
      variant="primary"
      className="self-start"
      disabled={restricted || !installUrl}
      onClick={() => installUrl && window.location.assign(installUrl)}
    >
      Connect GitHub
    </Button>
  );
}

/**
 * Before GitHub connects, a preview of what the step finds; after, the account it is connected to
 * and the choice in place (a repository to link, then the agents found). The other states say
 * what stands in the way.
 */
function StepBody({
  projectId,
  organizationName,
  view,
  installUrl,
  repositoriesHref,
  restricted,
  account,
  projectName,
}: {
  projectId: string;
  organizationName: string;
  view: GitHubPanel;
  installUrl: string | null;
  repositoriesHref: string;
  restricted: boolean;
  account: { login: string; kind: string | null } | null;
  projectName: string;
}) {
  if (view.kind === "connect") {
    return (
      <div className="flex flex-col gap-4">
        <PanelCard>
          <PreviewHeader label="What Ratel finds" />
          <ul aria-hidden className="divide-y divide-line">
            <li className="opacity-80">
              <AgentRowContent name={projectName} folder="agents/…" chevron={false} />
            </li>
            {[40, 28].map((width) => (
              <li key={width} className="flex items-center gap-3 py-3 opacity-50">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-hover text-fg-faint">
                  <Bot aria-hidden className="size-4" strokeWidth={1.5} />
                </span>
                <span className="flex flex-1 flex-col gap-2">
                  <span className="h-2.5 rounded-full bg-line" style={{ width: `${width}%` }} />
                  <span className="h-2 w-1/5 rounded-full bg-line" />
                </span>
              </li>
            ))}
          </ul>
        </PanelCard>
        <ConnectButton installUrl={installUrl} restricted={restricted} />
        {/* What the App's permissions are for (GITHUB_APP_PERMISSIONS, docs/github-repositories.md). */}
        <p className="text-xs text-fg-subtle">
          It reads your code. It writes only for the setup you start: a pull request, a CI key and
          the eval comment on your pull requests.
        </p>
      </div>
    );
  }
  if (view.kind === "pick" || view.kind === "agents" || view.kind === "detecting") {
    const header = account ? (
      <AccountRow
        avatar={`https://github.com/${encodeURIComponent(account.login)}.png?size=64`}
        name={account.login}
        detail={account.kind === "User" ? "Personal account" : "Organization"}
        action={
          installUrl ? (
            <Button
              size="sm"
              variant="ghost"
              disabled={restricted}
              onClick={() => window.location.assign(installUrl)}
            >
              Change
            </Button>
          ) : null
        }
      />
    ) : null;
    return (
      <PanelCard>
        {header ??
          (view.kind === "agents" ? (
            <PreviewHeader label={`${plural(view.agents.length, "agent")} found`} />
          ) : null)}
        {view.kind === "pick" ? (
          <RepositoryRows
            projectId={projectId}
            repositories={view.repositories}
            restricted={restricted}
            owner={account?.login ?? null}
          />
        ) : view.kind === "detecting" ? (
          <p role="status" className="flex items-center gap-3 py-3 text-ui text-fg">
            <DotLoader size="sm" />
            <span className="min-w-0">
              Reading{" "}
              <Names names={view.repositories.map((name) => withoutOwner(name, account?.login))} />{" "}
              for agents.
            </span>
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {view.detecting ? (
              <li role="status" className="flex items-center gap-3 py-3 text-ui text-fg-muted">
                <DotLoader size="sm" />
                Still reading.
              </li>
            ) : null}
            {view.agents.map((agent) => (
              <li key={agent.id}>
                <Link
                  href={`${repositoriesHref}${paneQuery({ kind: "repository", repositoryId: agent.repositoryId })}`}
                  className="group block outline-none focus-visible:ring-2 focus-visible:ring-focus"
                >
                  <AgentRowContent
                    name={agent.name}
                    folder={`${agent.folder || "/"}${agent.repository ? ` · ${withoutOwner(agent.repository, account?.login)}` : ""}`}
                  />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </PanelCard>
    );
  }
  return (
    <Body organizationName={organizationName} view={view} repositoriesHref={repositoriesHref} />
  );
}

/** A repository's name without the account the panel already names. */
function withoutOwner(fullName: string, owner: string | undefined): string {
  return owner && fullName.startsWith(`${owner}/`) ? fullName.slice(owner.length + 1) : fullName;
}

function AgentRowContent({
  name,
  folder,
  chevron = true,
}: {
  name: string;
  folder: string;
  chevron?: boolean;
}) {
  return (
    <span className="flex items-center gap-3 py-3">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-hover text-fg-muted">
        <Bot aria-hidden className="size-4" strokeWidth={1.5} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-ui font-medium text-fg">{name}</span>
        <span translate="no" className="truncate font-mono text-xs text-fg-subtle">
          {folder}
        </span>
      </span>
      {chevron ? <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-subtle" /> : null}
    </span>
  );
}

function RepositoryRows({
  projectId,
  repositories,
  restricted,
  owner,
}: {
  projectId: string;
  repositories: { repositoryId: number; fullName: string }[];
  restricted: boolean;
  /** The account named above the list: its repositories show without it. */
  owner: string | null;
}) {
  const router = useRouter();
  const [linking, setLinking] = useState<number | null>(null);
  const shown = (fullName: string) =>
    owner && fullName.startsWith(`${owner}/`) ? fullName.slice(owner.length + 1) : fullName;
  async function link(repository: { repositoryId: number; fullName: string }) {
    setLinking(repository.repositoryId);
    try {
      const result = await linkRepositoryAction(projectId, repository.repositoryId);
      if (!result.ok) {
        toast({ title: "Couldn't link the repository", description: result.error, tone: "danger" });
        return;
      }
      router.refresh();
    } finally {
      setLinking(null);
    }
  }
  if (repositories.length === 0) {
    return <p className="py-3 text-ui text-fg-muted">No repository yet. Add one on GitHub.</p>;
  }
  return (
    <ul className="divide-y divide-line">
      {repositories.map((repository) => (
        <li
          key={repository.repositoryId}
          className="flex items-center justify-between gap-3 py-2.5"
        >
          <span className="flex min-w-0 items-center gap-2.5 text-ui text-fg">
            <FolderGit2 aria-hidden className="size-4 shrink-0 text-fg-subtle" strokeWidth={1.5} />
            <span
              translate="no"
              title={repository.fullName}
              className="line-clamp-2 [overflow-wrap:anywhere]"
            >
              {shown(repository.fullName)}
            </span>
          </span>
          <Button
            size="sm"
            variant="primary"
            disabled={restricted || linking !== null}
            loading={linking === repository.repositoryId}
            onClick={() => link(repository)}
            aria-label={`Link ${repository.fullName}`}
          >
            Link
          </Button>
        </li>
      ))}
    </ul>
  );
}

/** The states where something stands in the way of linking a repository. */
function Body({
  organizationName,
  view,
  repositoriesHref,
}: {
  organizationName: string;
  view: Extract<GitHubPanel, { kind: "app_missing" | "ask_admin" | "no_agents" }>;
  repositoriesHref: string;
}) {
  switch (view.kind) {
    case "app_missing":
      return (
        <Lead text="This install has no GitHub App yet. Create it once in Settings › Repositories, then come back to link a repository.">
          <Link href={repositoriesHref} className={buttonVariants({ variant: "primary" })}>
            Set up the GitHub App
          </Link>
        </Lead>
      );
    case "ask_admin":
      return (
        <p className="text-ui text-fg-muted">
          Only an admin of {organizationName} installs the GitHub App and links a repository. Ask
          one of them to open this step, or skip it for now.
        </p>
      );
    case "no_agents":
      return (
        <Lead
          text={`Ratel found no agent in ${view.repositories.join(", ")}. It reads the default branch again on each push.`}
        >
          <Link href={repositoriesHref} className={buttonVariants()}>
            Open Settings › Repositories
          </Link>
        </Lead>
      );
  }
}

function Lead({ text, children }: { text: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-4">
      <p className="text-ui text-fg-muted">{text}</p>
      {children}
    </div>
  );
}

function Names({ names }: { names: readonly string[] }) {
  return (
    <span translate="no" className="font-medium [overflow-wrap:anywhere]">
      {names.join(", ")}
    </span>
  );
}

/** Reads the page again every few seconds while the detection runs. */
function useDetectionRefresh(running: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => router.refresh(), DETECTION_POLL_MS);
    return () => window.clearInterval(timer);
  }, [running, router]);
}
