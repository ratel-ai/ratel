"use client";

import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { DotLoader } from "@ratel/design-system/dot-matrix";
import { Callout } from "@ratel/design-system/states";
import { toast } from "@ratel/design-system/toast";
import { Bot, ChevronRight, FileSearch, FolderGit2, GitPullRequest } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { linkRepositoryAction } from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";
import type { GitHubPanel } from "@/lib/console/onboarding/flow/panels";
import { paneQuery, plural } from "@/lib/console/repositories/page-model";
import { SUPPORT_SESSION_RESTRICTED_MESSAGE } from "@/lib/platform/support-session-policy";
import { AccountRow, PanelCard, PermissionList, PreviewHeader } from "./panel-parts";

/** Prototype: the panel's look before and after GitHub connects. */
export type PanelStyle = "preview" | "inline" | "combo";

/** How often the panel reads the detection again while it runs. */
const DETECTION_POLL_MS = 4_000;

export function GitHubPanelView({
  projectId,
  organizationName,
  view,
  installUrl,
  repositoriesHref,
  restricted,
  style,
  account,
  projectName,
}: {
  projectId: string;
  organizationName: string;
  view: GitHubPanel;
  style?: PanelStyle;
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
      {style ? (
        <StyledBody
          style={style}
          projectId={projectId}
          organizationName={organizationName}
          view={view}
          installUrl={installUrl}
          repositoriesHref={repositoriesHref}
          restricted={restricted}
          account={account ?? null}
          projectName={projectName}
        />
      ) : (
        <Body
          projectId={projectId}
          organizationName={organizationName}
          view={view}
          installUrl={installUrl}
          repositoriesHref={repositoriesHref}
          restricted={restricted}
        />
      )}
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

/** Prototype directions: a preview of what the step finds, or what Ratel reads then the choice. */
function StyledBody({
  style,
  projectId,
  organizationName,
  view,
  installUrl,
  repositoriesHref,
  restricted,
  account,
  projectName,
}: {
  style: PanelStyle;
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
        {style !== "inline" ? (
          <PanelCard>
            <PreviewHeader label="What Ratel finds" />
            <ul aria-hidden className="divide-y divide-line">
              <li className="opacity-80">
                <AgentRowContent name={projectName} folder="agents/…" chevron={false} />
              </li>
              {[40, 28].map((width) => (
                <li key={width} className="flex items-center gap-3 px-4 py-3 opacity-50">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-line-strong text-fg-faint">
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
        ) : (
          <PermissionList
            label="The GitHub App"
            items={[
              { icon: FileSearch, text: "Reads your code to find the agents in it." },
              {
                icon: GitPullRequest,
                text: "Writes only when you ask: a setup pull request or a CI key.",
              },
            ]}
          />
        )}
        <ConnectButton installUrl={installUrl} restricted={restricted} />
      </div>
    );
  }
  if (view.kind === "pick" || view.kind === "agents" || view.kind === "detecting") {
    const header =
      style !== "preview" && account ? (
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
            owner={style !== "preview" ? (account?.login ?? null) : null}
          />
        ) : view.kind === "detecting" ? (
          <p role="status" className="flex items-center gap-3 px-4 py-3 text-ui text-fg">
            <DotLoader size="sm" />
            <span className="min-w-0">
              Reading <Names names={view.repositories} /> for agents.
            </span>
          </p>
        ) : (
          <ul className="divide-y divide-line">
            {view.agents.map((agent) => (
              <li key={agent.id}>
                <Link
                  href={`${repositoriesHref}${paneQuery({ kind: "repository", repositoryId: agent.repositoryId })}`}
                  className="block outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus"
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
    <Body
      projectId={projectId}
      organizationName={organizationName}
      view={view}
      installUrl={installUrl}
      repositoriesHref={repositoriesHref}
      restricted={restricted}
    />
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
    <span className="flex items-center gap-3 px-4 py-3">
      <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-line-strong text-fg-muted">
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
    return <p className="px-4 py-3 text-ui text-fg-muted">No repository yet. Add one on GitHub.</p>;
  }
  return (
    <ul className="divide-y divide-line">
      {repositories.map((repository) => (
        <li
          key={repository.repositoryId}
          className="flex items-center justify-between gap-3 px-4 py-2.5"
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

function Body({
  projectId,
  organizationName,
  view,
  installUrl,
  repositoriesHref,
  restricted,
}: {
  projectId: string;
  organizationName: string;
  view: GitHubPanel;
  installUrl: string | null;
  repositoriesHref: string;
  restricted: boolean;
}) {
  switch (view.kind) {
    case "connect":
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
    case "pick":
      return (
        <RepositoryPicker
          projectId={projectId}
          repositories={view.repositories}
          installUrl={installUrl}
          restricted={restricted}
        />
      );
    case "detecting":
      return (
        <p
          role="status"
          className="flex items-center gap-3 rounded-lg border border-line px-4 py-3 text-ui text-fg"
        >
          <DotLoader size="sm" />
          <span className="min-w-0">
            Reading <Names names={view.repositories} /> for agents. This takes a minute or two.
          </span>
        </p>
      );
    case "agents":
      return (
        <FoundAgents
          agents={view.agents}
          detecting={view.detecting}
          repositoriesHref={repositoriesHref}
        />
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
    <span translate="no" className="font-medium break-all">
      {names.join(", ")}
    </span>
  );
}

function RepositoryPicker({
  projectId,
  repositories,
  installUrl,
  restricted,
}: {
  projectId: string;
  repositories: { repositoryId: number; fullName: string }[];
  installUrl: string | null;
  restricted: boolean;
}) {
  const router = useRouter();
  const [linking, setLinking] = useState<number | null>(null);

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

  return (
    <div className="flex flex-col gap-3">
      {repositories.length === 0 ? (
        <p className="text-ui text-fg-muted">
          The GitHub App reaches no repository yet. Add yours on GitHub.
        </p>
      ) : null}
      {repositories.length > 0 ? (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {repositories.map((repository) => (
            <li
              key={repository.repositoryId}
              className="flex items-center justify-between gap-3 px-4 py-2.5"
            >
              <span className="flex min-w-0 items-center gap-2.5 text-ui text-fg">
                <FolderGit2 aria-hidden className="size-4 shrink-0" strokeWidth={1.5} />
                <span translate="no" className="truncate">
                  {repository.fullName}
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
      ) : null}
      {installUrl ? (
        <Button
          variant="ghost"
          className="self-start"
          disabled={restricted}
          onClick={() => window.location.assign(installUrl)}
        >
          {repositories.length > 0
            ? "Add another repository on GitHub"
            : "Add a repository on GitHub"}
        </Button>
      ) : null}
    </div>
  );
}

function FoundAgents({
  agents,
  detecting,
  repositoriesHref,
}: {
  agents: {
    id: string;
    name: string;
    folder: string;
    repository: string | null;
    repositoryId: number;
  }[];
  detecting: boolean;
  repositoriesHref: string;
}) {
  return (
    <div className="flex flex-col gap-3">
      <p role="status" className="flex items-center gap-2 text-ui text-fg-muted">
        {detecting ? <DotLoader size="sm" /> : null}
        {detecting
          ? `${plural(agents.length, "agent")} found so far. Ratel is still reading.`
          : `Ratel found ${plural(agents.length, "agent")}.`}
      </p>
      <ul className="divide-y divide-line rounded-lg border border-line">
        {agents.map((agent) => (
          <li key={agent.id}>
            <Link
              href={`${repositoriesHref}${paneQuery({ kind: "repository", repositoryId: agent.repositoryId })}`}
              className="flex items-center gap-3 px-4 py-3 outline-none transition-colors duration-120 hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus"
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md border border-line-strong text-fg-muted">
                <Bot aria-hidden className="size-4" strokeWidth={1.5} />
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-ui font-medium text-fg">{agent.name}</span>
                <span translate="no" className="truncate font-mono text-xs text-fg-subtle">
                  {agent.folder || "/"}
                  {agent.repository ? ` · ${agent.repository}` : ""}
                </span>
              </span>
              <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-subtle" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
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
