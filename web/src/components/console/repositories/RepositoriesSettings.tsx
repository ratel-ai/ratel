"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { ConfirmDialog } from "@ratel/design-system/dialog";
import { DotLoader } from "@ratel/design-system/dot-matrix";
import { LinkPending } from "@ratel/design-system/link-pending";
import { SELECTION_SCOPE, selectionLink } from "@ratel/design-system/link-selection";
import { Pending } from "@ratel/design-system/pending";
import { DIM_FOR_REGION, PENDING_REGION } from "@ratel/design-system/pending-reach";
import { Callout } from "@ratel/design-system/states";
import { toast } from "@ratel/design-system/toast";
import { Check, ExternalLink, FolderGit2, GitFork, Plus, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import {
  linkRepositoryAction,
  redetectCodeAgentsAction,
  unlinkRepositoryAction,
} from "@/app/(console)/(repositories-gate)/project/[projectId]/settings/repositories/actions";
import {
  detectionLine,
  paneQuery,
  type RepositoriesPane,
} from "@/lib/console/repositories/page-model";
import type { ChecklistLine } from "@/lib/console/repositories/status-checklist";
import { SUPPORT_SESSION_RESTRICTED_MESSAGE } from "@/lib/platform/support-session-policy";
import type { CodeAgentList, DetectionStatus, Release } from "@/lib/views/repositories";
import { ratelBuilds } from "@/lib/views/repositories/build-branch";
import { installationSettingsUrl } from "@/lib/views/repositories/github/installation-url";
import type {
  AvailableRepository,
  LinkedRepository,
  ProjectRepositories,
} from "@/lib/views/repositories/links";
import type { GitHubAppSetupView } from "@/lib/views/repositories/wiring";
import { BuildBranchLine } from "./BuildBranchLine";
import { CodeAgents } from "./CodeAgents";
import { CreateGitHubApp } from "./CreateGitHubApp";
import { ReleasesTable } from "./ReleasesTable";
import { StatusChecklist } from "./StatusChecklist";

/** The wizard's address and its button's words (`sandboxEntryWords`), or null: no button. */
export type FirstBuild = { href: string; label: string } | null;

const LEFT_ITEM =
  "flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-ui outline-none transition-colors duration-120 hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus [&_svg]:size-4 [&_svg]:shrink-0";

/**
 * Settings > Repositories, inside the settings panel. With nothing connected: one card that
 * connects GitHub. Connected: two panes. The left lists the linked repositories, the ones the
 * installations can still link (muted, with `Link`), a rule and `GitHub connection`. The right shows
 * the selected item, which the URL holds (`?repo=<id>` or `?view=connection`). Nothing here builds
 * a sandbox: the page offers the Sandboxes wizard once, before the first build.
 */
export function RepositoriesSettings({
  projectId,
  root,
  repositories,
  agents,
  detections = {},
  releases = [],
  checklist = null,
  pane,
  installUrl,
  appSetup,
  appCreated,
  ownApp = false,
  installed,
  restricted,
  firstBuild,
}: {
  projectId: string;
  /** This page's path, which the pane links extend with their query. */
  root: string;
  repositories: ProjectRepositories;
  agents: CodeAgentList;
  /** The last detection of each repository, by repository id. */
  detections?: Record<number, DetectionStatus>;
  /** The project's releases of 30 days, oldest first (RAT-2206); empty without a linked repository. */
  releases?: Release[];
  /** The status checklist of the open repository, or null when no repository is open. */
  checklist?: ChecklistLine[] | null;
  pane: RepositoriesPane;
  /** The App's install link for this project and person; null until the App is set up. */
  installUrl: string | null;
  /** What to offer while the install has no GitHub App (`ready` once it has one). */
  appSetup: GitHubAppSetupView;
  /** GitHub just sent the admin back from creating the App. */
  appCreated: boolean;
  /** Open source: the App is the install's own ("your GitHub App"), not Ratel's. */
  ownApp?: boolean;
  /** The installation GitHub just sent the person back from, if any. */
  installed: number | null;
  /** Inside an admin support session: nothing is linked or unlinked. */
  restricted: boolean;
  /**
   * The Sandboxes wizard and its button's words, while no agent of these repositories has a build
   * or a sandbox.
   */
  firstBuild: FirstBuild;
}) {
  const connected = repositories.installations.length > 0 || repositories.linked.length > 0;
  return (
    <div className="flex flex-col gap-4">
      {restricted ? <Callout tone="info">{SUPPORT_SESSION_RESTRICTED_MESSAGE}</Callout> : null}
      {connected ? (
        <TwoPanes
          projectId={projectId}
          root={root}
          repositories={repositories}
          agents={agents}
          detections={detections}
          releases={releases}
          checklist={checklist}
          pane={pane}
          installUrl={installUrl}
          restricted={restricted}
          firstBuild={firstBuild}
        />
      ) : (
        <>
          {installed !== null ? (
            <p
              role="status"
              className="flex items-center gap-3 rounded-lg border border-line px-4 py-3 text-ui text-fg"
            >
              <DotLoader size="sm" />
              Finishing the GitHub connection.
            </p>
          ) : null}
          {appCreated && installUrl ? (
            <Callout tone="success">
              The GitHub App is created. Install it on your repositories to connect them.
            </Callout>
          ) : null}
          {installUrl ? (
            <ConnectCard installUrl={installUrl} restricted={restricted} ownApp={ownApp} />
          ) : (
            <CreateGitHubApp setup={appSetup} restricted={restricted} />
          )}
        </>
      )}
    </div>
  );
}

function ConnectCard({
  installUrl,
  restricted,
  ownApp,
}: {
  installUrl: string;
  restricted: boolean;
  ownApp: boolean;
}) {
  return (
    <div className="flex flex-col items-start gap-4 rounded-lg border border-line p-5">
      <p className="text-sm text-fg">
        {ownApp
          ? "Install your GitHub App on the repositories that hold your agents."
          : "Install the Ratel GitHub App on the repositories that hold your agents."}
      </p>
      <Button
        variant="primary"
        disabled={restricted}
        onClick={() => window.location.assign(installUrl)}
      >
        Connect GitHub
      </Button>
    </div>
  );
}

function TwoPanes({
  projectId,
  root,
  repositories,
  agents,
  detections,
  releases,
  checklist,
  pane,
  installUrl,
  restricted,
  firstBuild,
}: {
  projectId: string;
  root: string;
  repositories: ProjectRepositories;
  agents: CodeAgentList;
  detections: Record<number, DetectionStatus>;
  releases: Release[];
  checklist: ChecklistLine[] | null;
  pane: RepositoriesPane;
  installUrl: string | null;
  restricted: boolean;
  firstBuild: FirstBuild;
}) {
  const router = useRouter();
  const [clicked, setClicked] = useState<number | null>(null);
  const [pending, startTransition] = useTransition();
  // Linking lasts until the linked repository's pane is on screen.
  const linking = pending ? clicked : null;

  function link(repository: AvailableRepository) {
    setClicked(repository.repositoryId);
    startTransition(async () => {
      const result = await linkRepositoryAction(projectId, repository.repositoryId);
      if (!result.ok) {
        toast({ title: "Couldn't link the repository", description: result.error, tone: "danger" });
        return;
      }
      toast({
        title: "Repository linked",
        description: `Ratel is finding the agents in ${repository.fullName}.`,
        tone: "success",
      });
      // Open the linked repository: its agents show there once Ratel has read the code.
      startTransition(() =>
        router.push(
          `${root}${paneQuery({ kind: "repository", repositoryId: repository.repositoryId })}`,
        ),
      );
    });
  }

  const selected =
    pane.kind === "repository"
      ? repositories.linked.find((repository) => repository.repositoryId === pane.repositoryId)
      : undefined;
  const leftLink = (target: RepositoriesPane, current: boolean) => ({
    href: `${root}${paneQuery(target)}`,
    "aria-current": current ? ("page" as const) : undefined,
    className: cn(
      LEFT_ITEM,
      "text-fg-muted hover:text-fg",
      current && "bg-selected font-medium text-fg hover:bg-selected",
      selectionLink(current),
    ),
  });

  return (
    <div className={cn("grid gap-6 md:grid-cols-[16rem_minmax(0,1fr)] lg:gap-8", PENDING_REGION)}>
      <Pending when={linking !== null} reach="region" />
      <nav aria-label="Repositories" className={cn("flex min-w-0 flex-col gap-1", SELECTION_SCOPE)}>
        {repositories.linked.map((repository) => (
          <Link
            key={repository.repositoryId}
            {...leftLink(
              { kind: "repository", repositoryId: repository.repositoryId },
              selected?.repositoryId === repository.repositoryId,
            )}
          >
            <FolderGit2 aria-hidden strokeWidth={1.5} />
            <span translate="no" className="truncate">
              {repository.fullName}
            </span>
            <LinkPending reach="region" />
          </Link>
        ))}
        {repositories.available.length > 0 ? (
          <Link {...leftLink({ kind: "link" }, pane.kind === "link")}>
            <Plus aria-hidden strokeWidth={1.5} />
            Link repositories
            <LinkPending reach="region" />
          </Link>
        ) : null}
        {repositories.available.map((repository) => (
          <div
            key={repository.repositoryId}
            className={cn(LEFT_ITEM, "justify-between pr-1 text-fg-faint hover:bg-transparent")}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <FolderGit2 aria-hidden strokeWidth={1.5} />
              <span translate="no" className="truncate">
                {repository.fullName}
              </span>
            </span>
            <Button
              size="sm"
              variant="ghost"
              disabled={restricted || linking !== null}
              onClick={() => link(repository)}
              aria-label={`Link ${repository.fullName}`}
            >
              {linking === repository.repositoryId ? "Linking…" : "Link"}
            </Button>
          </div>
        ))}
        <hr className="my-2 border-line" />
        <Link
          {...leftLink(
            { kind: "connection" },
            pane.kind === "connection" || (!selected && pane.kind !== "link"),
          )}
        >
          <GitFork aria-hidden strokeWidth={1.5} />
          GitHub connection
          <LinkPending reach="region" />
        </Link>
      </nav>
      <div className={cn("min-w-0", DIM_FOR_REGION)}>
        {pane.kind === "link" && !selected ? (
          <LinkStep
            root={root}
            available={repositories.available}
            linking={linking}
            restricted={restricted}
            onLink={link}
          />
        ) : selected ? (
          <RepositoryDetail
            projectId={projectId}
            repository={selected}
            agents={agents}
            detection={detections[selected.repositoryId] ?? null}
            releases={releases}
            checklist={checklist}
            restricted={restricted}
            firstBuild={firstBuild}
          />
        ) : (
          <ConnectionDetail
            installations={repositories.installations}
            installUrl={installUrl}
            restricted={restricted}
          />
        )}
      </div>
    </div>
  );
}

const LINK_STEPS = ["Connect GitHub", "Link repositories", "Ratel finds the agents"] as const;

/**
 * The step after Connect GitHub: the repositories of the installations, each with `Link`. Linking
 * stays a choice per repository: an installation can cover a whole organization, and each link
 * reads the code with a model.
 */
function LinkStep({
  root,
  available,
  linking,
  restricted,
  onLink,
}: {
  root: string;
  available: readonly AvailableRepository[];
  linking: number | null;
  restricted: boolean;
  onLink: (repository: AvailableRepository) => void;
}) {
  return (
    <div className="flex flex-col gap-5">
      <ol aria-label="Steps" className="flex flex-wrap items-center gap-x-4 gap-y-2 text-ui">
        {LINK_STEPS.map((step, index) => (
          <li
            key={step}
            aria-current={index === 1 ? "step" : undefined}
            className={cn(
              "flex items-center gap-2",
              index === 0 ? "text-fg-muted" : index === 1 ? "font-medium text-fg" : "text-fg-faint",
            )}
          >
            <span
              aria-hidden
              className={cn(
                "flex size-5 items-center justify-center rounded-full border text-xs",
                index === 1 ? "border-fg text-fg" : "border-line",
              )}
            >
              {index === 0 ? <Check className="size-3" /> : index + 1}
            </span>
            {step}
          </li>
        ))}
      </ol>
      <div>
        <h3 className="text-sm font-semibold text-fg">Link your repositories</h3>
        <p className="mt-1 text-ui text-fg-muted">
          GitHub is connected. Now link the repositories that hold this project&apos;s agents. Ratel
          reads each one you link, finds its agents and matches them with your traces.
        </p>
      </div>
      <ul className="divide-y divide-line rounded-lg border border-line">
        {available.map((repository) => (
          <li
            key={repository.repositoryId}
            className="flex items-center justify-between gap-3 px-4 py-3"
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <FolderGit2 aria-hidden strokeWidth={1.5} className="size-4 shrink-0 text-fg-muted" />
              <span translate="no" className="truncate text-ui font-medium text-fg">
                {repository.fullName}
              </span>
              {repository.private ? <Badge>Private</Badge> : null}
            </span>
            <Button
              size="sm"
              variant="primary"
              disabled={restricted || linking !== null}
              onClick={() => onLink(repository)}
              aria-label={`Link ${repository.fullName}`}
            >
              {linking === repository.repositoryId ? "Linking…" : "Link"}
            </Button>
          </li>
        ))}
      </ul>
      <p className="text-ui text-fg-muted">
        Missing a repository? Add it to the installation on GitHub, from{" "}
        <Link
          href={`${root}${paneQuery({ kind: "connection" })}`}
          className="text-fg underline underline-offset-2"
        >
          GitHub connection
        </Link>
        .
      </p>
    </div>
  );
}

/** How often the page reads the detection again while Ratel reads the code. */
const DETECTION_REFRESH_MS = 4000;

/** Refreshes the page every few seconds while `busy`, so a running detection shows its end. */
function useRefreshWhile(busy: boolean, refresh: () => void): void {
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(refresh, DETECTION_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [busy, refresh]);
}

/** The agents' status line: a loader while Ratel reads the code. */
function DetectionLine({ line }: { line: { text: string; busy: boolean } }) {
  return (
    <span role="status" className="flex items-center gap-2 text-ui text-fg-muted">
      {line.busy ? <DotLoader size="sm" /> : null}
      {line.text}
    </span>
  );
}

function RepositoryDetail({
  projectId,
  repository,
  agents,
  detection,
  releases,
  checklist,
  restricted,
  firstBuild,
}: {
  projectId: string;
  repository: LinkedRepository;
  agents: CodeAgentList;
  /** The repository's last detection, null when none is known. */
  detection: DetectionStatus | null;
  releases: Release[];
  /** The repository's status checklist; null while the page has none for it. */
  checklist: ChecklistLine[] | null;
  restricted: boolean;
  firstBuild: FirstBuild;
}) {
  const router = useRouter();
  const [finding, setFinding] = useState(false);
  const [unlinkOpen, setUnlinkOpen] = useState(false);
  const own = agents.agents.filter((agent) => agent.repositoryId === repository.repositoryId);
  const line = detectionLine(detection, own);
  useRefreshWhile(line.busy, router.refresh);

  async function findAgents() {
    setFinding(true);
    try {
      const result = await redetectCodeAgentsAction(projectId, repository.repositoryId);
      toast(
        result.ok
          ? {
              title: "Finding agents",
              description: `Ratel reads ${repository.fullName} again.`,
              tone: "success",
            }
          : { title: "Couldn't find agents", description: result.error, tone: "danger" },
      );
      // Show the queued detection at once; the busy line then refreshes until it ends.
      if (result.ok) router.refresh();
    } finally {
      setFinding(false);
    }
  }

  // Awaited by ConfirmDialog, so a thrown error reaches its failure toast.
  async function unlink() {
    const result = await unlinkRepositoryAction(projectId, repository.repositoryId);
    if (!result.ok) {
      toast({ title: "Couldn't unlink the repository", description: result.error, tone: "danger" });
      return;
    }
    setUnlinkOpen(false);
    toast({ title: "Repository unlinked", description: repository.fullName, tone: "success" });
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 translate="no" className="truncate text-sm font-semibold text-fg">
            {repository.fullName}
          </h3>
          <BuildBranchLine
            branch={repository.defaultBranch}
            builds={own.some(ratelBuilds)}
            className="mt-1"
          />
        </div>
        <Button size="sm" disabled={restricted} onClick={() => setUnlinkOpen(true)}>
          Unlink
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" disabled={restricted || finding} onClick={findAgents}>
          <RefreshCw aria-hidden />
          {finding ? "Starting…" : "Find agents"}
        </Button>
        <DetectionLine line={line} />
      </div>
      {checklist ? (
        <StatusChecklist
          lines={checklist}
          onFindAgents={findAgents}
          findDisabled={restricted || finding}
        />
      ) : null}
      <ReleasesTable projectId={projectId} releases={releases} />
      <CodeAgents
        projectId={projectId}
        agents={own}
        agentKeys={agents.agentKeys}
        restricted={restricted}
      />
      {firstBuild ? (
        <Link
          href={firstBuild.href}
          className={cn(buttonVariants({ variant: "primary" }), "self-start")}
        >
          <Plus aria-hidden />
          {firstBuild.label}
        </Link>
      ) : null}
      <ConfirmDialog
        open={unlinkOpen}
        onOpenChange={setUnlinkOpen}
        title={`Unlink ${repository.fullName}?`}
        description="Ratel stops reading it for this project. The commits it recorded stay."
        confirmLabel="Unlink"
        onConfirm={unlink}
      />
    </div>
  );
}

function ConnectionDetail({
  installations,
  installUrl,
  restricted,
}: {
  installations: ProjectRepositories["installations"];
  installUrl: string | null;
  restricted: boolean;
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-fg">GitHub connection</h3>
          <p className="text-ui text-fg-muted">
            To add or remove repositories, change each installation on GitHub.
          </p>
        </div>
        {installUrl ? (
          <Button
            size="sm"
            disabled={restricted}
            onClick={() => window.location.assign(installUrl)}
          >
            <Plus aria-hidden />
            Connect another account
          </Button>
        ) : null}
      </div>
      <ul className="divide-y divide-line rounded-lg border border-line">
        {installations.map((installation) => (
          <li
            key={installation.installationId}
            className="flex items-center justify-between gap-3 px-4 py-3"
          >
            <span className="flex min-w-0 flex-col">
              <span translate="no" className="truncate text-ui font-medium text-fg">
                {installation.account}
              </span>
              <span className="text-xs text-fg-subtle">
                Installation {installation.installationId}
              </span>
            </span>
            <span className="flex items-center gap-3">
              {installation.reachable ? null : <Badge tone="warning">Not reachable</Badge>}
              <a
                href={installationSettingsUrl(installation)}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-md text-ui text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
              >
                Manage on GitHub
                <ExternalLink aria-hidden className="size-3.5" />
              </a>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
