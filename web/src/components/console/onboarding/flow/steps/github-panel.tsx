"use client";

import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { DotLoader } from "@ratel/design-system/dot-matrix";
import { Callout } from "@ratel/design-system/states";
import { toast } from "@ratel/design-system/toast";
import { CircleCheck, FolderGit2 } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useRef, useState } from "react";
import { linkRepositoryAction } from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";
import type { GitHubPanel } from "@/lib/console/onboarding/flow/panels";
import { plural } from "@/lib/console/repositories/page-model";
import { SUPPORT_SESSION_RESTRICTED_MESSAGE } from "@/lib/platform/support-session-policy";
import { StepCta } from "../step-cta";
import { AccountRow, PanelCard } from "./panel-parts";
import { Finishing, SuccessThenNext } from "./success-then-next";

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
  nextHref,
}: {
  projectId: string;
  organizationName: string;
  view: GitHubPanel;
  /** The flow's next step: once a repository is linked, the flow goes on there. */
  nextHref: string;
  /** The GitHub account the App is installed on. */
  account?: { login: string; kind: string | null } | null;
  /** The App's install link, back to this step; null until the App is set up. */
  installUrl: string | null;
  /** Settings › Repositories of the project. */
  repositoriesHref: string;
  /** Inside an admin support session: nothing is linked. */
  restricted: boolean;
}) {
  const running = view.kind === "detecting" || (view.kind === "agents" && view.detecting);
  useDetectionRefresh(running);
  // A repository being linked in place, then linked: the step says so, then the flow goes on.
  const [settling, setSettling] = useState<Settling | null>(null);
  const owner = account?.login;
  return (
    <div className="flex flex-col gap-4">
      {restricted ? <Callout tone="info">{SUPPORT_SESSION_RESTRICTED_MESSAGE}</Callout> : null}
      {restricted ? null : (
        <Suspense fallback={null}>
          <AdvanceAfterInstall
            projectId={projectId}
            view={view}
            owner={owner}
            onSettling={setSettling}
          />
        </Suspense>
      )}
      {settling?.kind === "linking" ? (
        <Finishing message={`Linking ${settling.name}`} />
      ) : settling?.kind === "linked" ? (
        <SuccessThenNext message={settling.message} nextHref={nextHref} />
      ) : (
        <StepBody
          projectId={projectId}
          organizationName={organizationName}
          view={view}
          installUrl={installUrl}
          repositoriesHref={repositoriesHref}
          restricted={restricted}
          account={account ?? null}
          onSettling={setSettling}
        />
      )}
    </div>
  );
}

type Settling = { kind: "linking"; name: string } | { kind: "linked"; message: string };

/**
 * Back from installing the App (`?installed=<id>`), the person has nothing left to choose when the
 * install reaches one repository: it is linked, the step says so, and the flow goes on while the
 * detection runs in the background. Already linked, the step says GitHub is connected and goes on
 * too. With several repositories, they pick.
 */
function AdvanceAfterInstall({
  projectId,
  view,
  owner,
  onSettling,
}: {
  projectId: string;
  view: GitHubPanel;
  owner: string | undefined;
  onSettling: (settling: Settling | null) => void;
}) {
  const router = useRouter();
  const justInstalled = useSearchParams().has("installed");
  const started = useRef(false);
  const only = view.kind === "pick" && view.repositories.length === 1 ? view.repositories[0] : null;
  const linked = view.kind === "detecting" || view.kind === "agents";
  useEffect(() => {
    if (!justInstalled || started.current || !(only || linked)) return;
    started.current = true;
    if (!only) {
      onSettling({ kind: "linked", message: "GitHub is connected." });
      return;
    }
    const name = withoutOwner(only.fullName, owner);
    onSettling({ kind: "linking", name });
    linkRepositoryAction(projectId, only.repositoryId).then(
      (result) => {
        if (result.ok) {
          onSettling({ kind: "linked", message: `${name} is linked.` });
          return;
        }
        onSettling(null);
        toast({ title: "Couldn't link the repository", description: result.error, tone: "danger" });
        router.refresh();
      },
      () => {
        onSettling(null);
        router.refresh();
      },
    );
  }, [justInstalled, only, linked, projectId, owner, onSettling, router]);
  return null;
}

function ConnectButton({
  installUrl,
  restricted,
}: {
  installUrl: string | null;
  restricted: boolean;
}) {
  return (
    <StepCta>
      <Button
        variant="primary"
        disabled={restricted || !installUrl}
        onClick={() => installUrl && window.location.assign(installUrl)}
      >
        Connect GitHub
      </Button>
    </StepCta>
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
  onSettling,
}: {
  projectId: string;
  organizationName: string;
  view: GitHubPanel;
  onSettling: (settling: Settling | null) => void;
  installUrl: string | null;
  repositoriesHref: string;
  restricted: boolean;
  account: { login: string; kind: string | null } | null;
}) {
  if (view.kind === "connect") {
    return (
      <div className="flex flex-col items-start gap-3">
        <ConnectButton installUrl={installUrl} restricted={restricted} />
        {/* What the App's permissions are for (GITHUB_APP_PERMISSIONS, docs/github-repositories.md). */}
        <p className="text-xs text-pretty text-fg-subtle">
          Ratel reads your code. It writes only what you start: a setup pull request, a CI key and
          eval comments.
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
        {header}
        {view.kind === "pick" ? (
          <RepositoryRows
            projectId={projectId}
            repositories={view.repositories}
            restricted={restricted}
            owner={account?.login ?? null}
            onSettling={onSettling}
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
          // What Ratel found: a result to read, not a menu. One block under the account, its
          // agents set under the line that counts them; the flow goes on under the card.
          <div className="flex flex-col gap-2 pt-4">
            <p className="flex items-center gap-2 text-ui text-fg">
              <CircleCheck
                aria-hidden
                strokeWidth={1.75}
                className="size-4 shrink-0 text-success"
              />
              {view.agents.length > 0
                ? `Ratel found ${plural(view.agents.length, "agent")} in your code.`
                : "Ratel found no agent yet."}
            </p>
            <ul className="flex flex-col gap-0.5 pl-6">
              {view.detecting ? (
                <li
                  role="status"
                  className="flex items-center gap-2.5 py-1.5 text-ui text-fg-muted"
                >
                  <DotLoader size="sm" />
                  Still reading.
                </li>
              ) : null}
              {view.agents.map((agent) => (
                <li key={agent.id}>
                  <AgentRowContent
                    name={agent.name}
                    folder={`${agent.folder || "/"}${agent.repository ? ` · ${withoutOwner(agent.repository, account?.login)}` : ""}`}
                  />
                </li>
              ))}
            </ul>
          </div>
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

function AgentRowContent({ name, folder }: { name: string; folder: string }) {
  return (
    <span className="flex min-w-0 flex-col py-1.5">
      <span className="truncate text-ui font-medium text-fg">{name}</span>
      <span translate="no" className="truncate text-xs text-fg-subtle">
        {folder}
      </span>
    </span>
  );
}

function RepositoryRows({
  projectId,
  repositories,
  restricted,
  owner,
  onSettling,
}: {
  projectId: string;
  repositories: { repositoryId: number; fullName: string }[];
  restricted: boolean;
  /** Says the repository is linked, then the flow goes on. */
  onSettling: (settling: Settling | null) => void;
  /** The account named above the list: its repositories show without it. */
  owner: string | null;
}) {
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
      // The detection runs in the background: nothing to wait for here.
      onSettling({ kind: "linked", message: `${shown(repository.fullName)} is linked.` });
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
        <p className="text-ui text-fg-muted">
          Ratel found no agent in {view.repositories.join(", ")}. It reads the default branch again
          on each push.
        </p>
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
