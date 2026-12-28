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
  connectInstallationAction,
  disconnectInstallationAction,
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
import type {
  CodeAgentList,
  CodeMcpServerList,
  DetectionStatus,
  OfferedInstallation,
  Release,
} from "@/lib/views/repositories";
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
import { McpServers } from "./McpServers";
import { ReleasesTable } from "./ReleasesTable";
import { StatusChecklist } from "./StatusChecklist";

/** The wizard's address and its button's words (`sandboxEntryWords`), or null: no button. */
export type FirstBuild = { href: string; label: string } | null;

/**
 * The installations GitHub listed for the reader after `Use an existing installation`
 * (`?offer=<id>`); `installations` is null when the offer expired or is not the reader's.
 */
export type InstallationOffer = { id: string; installations: OfferedInstallation[] | null } | null;

/** What a person reads about GitHub's install page, which lists accounts, not Ratel organizations. */
const GITHUB_PAGE_HELP =
  "GitHub then lists your GitHub accounts and organizations. Where the Ratel App is already installed, GitHub shows Configure: pick it, that is fine. GitHub lists the App's installations, not your Ratel organizations.";

/** A tab of the row above the content: a linked repository, Link repositories, GitHub connection. */
const TAB =
  "flex h-8 min-w-0 max-w-full items-center gap-2 rounded-md px-2.5 text-ui outline-none transition-colors duration-120 hover:bg-hover focus-visible:ring-2 focus-visible:ring-focus [&_svg]:size-4 [&_svg]:shrink-0";

/**
 * Settings > Repositories, inside the settings panel. With nothing connected: one card that
 * connects GitHub. Connected: a row of tabs (each linked repository, `Link repositories` while
 * the installations can still link one, and `GitHub connection` at the end) above the selected
 * item at the full width, which the URL holds (`?repo=<id>`, `?view=link` or `?view=connection`). Nothing here builds
 * a sandbox: the page offers the Sandboxes wizard once, before the first build.
 */
export function RepositoriesSettings({
  projectId,
  root,
  repositories,
  agents,
  mcpServers,
  evals = false,
  detections = {},
  releases = [],
  checklist = null,
  pane,
  installUrl,
  existingUrl = null,
  offer = null,
  organizationName = "this organization",
  isAdmin = false,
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
  /** The MCP servers of the code; none when a caller does not read them. */
  mcpServers?: CodeMcpServerList | null;
  /** Evals are on for the project. */
  evals?: boolean;
  /** The last detection of each repository, by repository id. */
  detections?: Record<number, DetectionStatus>;
  /** The project's releases of 30 days, oldest first (RAT-2206); empty without a linked repository. */
  releases?: Release[];
  /** The status checklist of the open repository, or null when no repository is open. */
  checklist?: ChecklistLine[] | null;
  pane: RepositoriesPane;
  /** The App's install link for this project and person; null until the App is set up. */
  installUrl: string | null;
  /**
   * GitHub's authorization of the App, to pick an installation that exists without the install
   * page (`Use an existing installation`); null until the App and its OAuth client are set up.
   */
  existingUrl?: string | null;
  /** The installations to pick from, after `Use an existing installation`. */
  offer?: InstallationOffer;
  /** The Ratel organization the GitHub connection is for. */
  organizationName?: string;
  /** An organization admin: may disconnect an installation. */
  isAdmin?: boolean;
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
      {offer ? (
        <ChooseInstallation
          projectId={projectId}
          root={root}
          offer={offer}
          organizationName={organizationName}
          existingUrl={existingUrl}
          installUrl={installUrl}
          restricted={restricted}
        />
      ) : null}
      {connected ? (
        <TwoPanes
          projectId={projectId}
          root={root}
          repositories={repositories}
          agents={agents}
          mcpServers={mcpServers}
          evals={evals}
          detections={detections}
          releases={releases}
          checklist={checklist}
          pane={pane}
          installUrl={installUrl}
          existingUrl={existingUrl}
          organizationName={organizationName}
          isAdmin={isAdmin}
          restricted={restricted}
          firstBuild={firstBuild}
        />
      ) : (
        <>
          {installed !== null ? (
            <p
              role="status"
              className="flex items-center gap-3 rounded-lg border border-line bg-raised px-4 py-3 text-ui text-fg"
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
            <ConnectCard
              installUrl={installUrl}
              existingUrl={existingUrl}
              organizationName={organizationName}
              restricted={restricted}
              ownApp={ownApp}
            />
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
  existingUrl,
  organizationName,
  restricted,
  ownApp,
}: {
  installUrl: string;
  existingUrl: string | null;
  organizationName: string;
  restricted: boolean;
  ownApp: boolean;
}) {
  return (
    <div className="flex flex-col items-start gap-4 rounded-lg border border-line bg-raised p-5">
      <div className="flex flex-col gap-1">
        <p className="text-sm text-fg">
          {ownApp
            ? "Install your GitHub App on the repositories that hold your agents."
            : "Install the Ratel GitHub App on the repositories that hold your agents."}
        </p>
        <p className="text-ui text-fg-muted">
          The connection is for the whole <span translate="no">{organizationName}</span>{" "}
          organization: each of its projects links its own repositories.
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          disabled={restricted}
          onClick={() => window.location.assign(installUrl)}
        >
          Connect GitHub
        </Button>
        {existingUrl ? (
          <Button disabled={restricted} onClick={() => window.location.assign(existingUrl)}>
            Use an existing installation
          </Button>
        ) : null}
      </div>
      <p className="text-xs text-fg-subtle">
        {GITHUB_PAGE_HELP}
        {existingUrl
          ? " Already installed on GitHub? “Use an existing installation” lists the installations that your GitHub account can access."
          : ""}
      </p>
    </div>
  );
}

/**
 * The installations GitHub listed for the reader, after `Use an existing installation`: each one
 * connects to the organization with one click. Closing it drops the `offer` from the address.
 */
function ChooseInstallation({
  projectId,
  root,
  offer,
  organizationName,
  existingUrl,
  installUrl,
  restricted,
}: {
  projectId: string;
  root: string;
  offer: NonNullable<InstallationOffer>;
  organizationName: string;
  existingUrl: string | null;
  installUrl: string | null;
  restricted: boolean;
}) {
  const router = useRouter();
  const [clicked, setClicked] = useState<number | null>(null);
  const [pending, startTransition] = useTransition();

  function connect(installation: OfferedInstallation) {
    setClicked(installation.installationId);
    startTransition(async () => {
      const result = await connectInstallationAction(
        projectId,
        offer.id,
        installation.installationId,
      );
      if (!result.ok) {
        toast({ title: "Couldn't connect GitHub", description: result.error, tone: "danger" });
        return;
      }
      toast({
        title: "GitHub connected",
        description: `${installation.account} is connected for the whole ${organizationName} organization.`,
        tone: "success",
      });
      startTransition(() => router.replace(`${root}${paneQuery({ kind: "link" })}`));
    });
  }

  return (
    <section
      aria-labelledby="choose-installation"
      className="flex flex-col gap-3 rounded-lg border border-line bg-raised p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <h3 id="choose-installation" className="text-sm font-semibold text-fg">
            Choose a GitHub installation
          </h3>
          <p className="text-ui text-fg-muted">
            These are the installations of the Ratel App that your GitHub account can access.
            Connect one to <span translate="no">{organizationName}</span>: each of its projects can
            then link its repositories.
          </p>
        </div>
        <Link href={root} className={buttonVariants({ size: "sm", variant: "ghost" })}>
          Close
        </Link>
      </div>
      {offer.installations === null ? (
        <Callout tone="warning">
          This list expired. Use an existing installation again.
          {existingUrl ? (
            <>
              {" "}
              <a href={existingUrl} className="underline">
                Ask GitHub again
              </a>
            </>
          ) : null}
        </Callout>
      ) : offer.installations.length === 0 ? (
        <Callout tone="info">
          Your GitHub account can access no installation of the Ratel App.{" "}
          {installUrl ? (
            <a href={installUrl} className="underline">
              Install it on GitHub
            </a>
          ) : null}
        </Callout>
      ) : (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {offer.installations.map((installation) => (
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
                {installation.connected ? <Badge tone="success">Connected</Badge> : null}
                <Button
                  size="sm"
                  variant={installation.connected ? "secondary" : "primary"}
                  disabled={restricted || pending}
                  onClick={() => connect(installation)}
                >
                  {pending && clicked === installation.installationId ? (
                    <DotLoader size="sm" />
                  ) : null}
                  {installation.connected ? "Connect again" : "Connect"}
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function TwoPanes({
  projectId,
  root,
  repositories,
  agents,
  mcpServers,
  evals = false,
  detections,
  releases,
  checklist,
  pane,
  installUrl,
  existingUrl,
  organizationName,
  isAdmin,
  restricted,
  firstBuild,
}: {
  projectId: string;
  root: string;
  repositories: ProjectRepositories;
  agents: CodeAgentList;
  /** The MCP servers of the code; none when a caller does not read them. */
  mcpServers?: CodeMcpServerList | null;
  /** Evals are on for the project. */
  evals?: boolean;
  detections: Record<number, DetectionStatus>;
  releases: Release[];
  checklist: ChecklistLine[] | null;
  pane: RepositoriesPane;
  installUrl: string | null;
  existingUrl: string | null;
  organizationName: string;
  isAdmin: boolean;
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
      TAB,
      "text-fg-muted hover:text-fg",
      current && "bg-selected font-medium text-fg hover:bg-selected",
      selectionLink(current),
    ),
  });

  return (
    <div className={cn("flex flex-col gap-5", PENDING_REGION)}>
      <Pending when={linking !== null} reach="region" />
      <nav
        aria-label="Repositories"
        className={cn(
          "flex min-w-0 flex-wrap items-center gap-1 border-b border-line pb-2",
          SELECTION_SCOPE,
        )}
      >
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
            <span className="text-xs text-fg-subtle">{repositories.available.length}</span>
            <LinkPending reach="region" />
          </Link>
        ) : null}
        <span className="ml-auto" />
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
            mcpServers={mcpServers}
            evals={evals}
            detection={detections[selected.repositoryId] ?? null}
            releases={releases}
            checklist={checklist}
            restricted={restricted}
            firstBuild={firstBuild}
          />
        ) : (
          <ConnectionDetail
            projectId={projectId}
            installations={repositories.installations}
            installUrl={installUrl}
            existingUrl={existingUrl}
            organizationName={organizationName}
            isAdmin={isAdmin}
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
      <ul className="divide-y divide-line rounded-lg border border-line bg-raised">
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
  mcpServers,
  evals = false,
  detection,
  releases,
  checklist,
  restricted,
  firstBuild,
}: {
  projectId: string;
  repository: LinkedRepository;
  agents: CodeAgentList;
  /** The MCP servers of the code; none when a caller does not read them. */
  mcpServers?: CodeMcpServerList | null;
  /** Evals are on for the project. */
  evals?: boolean;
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
        {/* The tab above names the repository: no heading here. */}
        <div className="min-w-0">
          <BuildBranchLine branch={repository.defaultBranch} builds={own.some(ratelBuilds)} />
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
      {mcpServers ? (
        <McpServers
          projectId={projectId}
          servers={mcpServers.servers.filter(
            (server) => server.repositoryId === repository.repositoryId,
          )}
          serverKeys={mcpServers.serverKeys}
          evals={evals}
          detection={detection}
          restricted={restricted}
        />
      ) : null}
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
  projectId,
  installations,
  installUrl,
  existingUrl,
  organizationName,
  isAdmin,
  restricted,
}: {
  projectId: string;
  installations: ProjectRepositories["installations"];
  installUrl: string | null;
  existingUrl: string | null;
  organizationName: string;
  isAdmin: boolean;
  restricted: boolean;
}) {
  const [disconnecting, setDisconnecting] = useState<
    ProjectRepositories["installations"][number] | null
  >(null);

  // Awaited by ConfirmDialog, so a thrown error reaches its failure toast.
  async function disconnect() {
    if (!disconnecting) return;
    const result = await disconnectInstallationAction(projectId, disconnecting.installationId);
    if (!result.ok) {
      toast({ title: "Couldn't disconnect", description: result.error, tone: "danger" });
      return;
    }
    toast({
      title: "Installation disconnected",
      description: disconnecting.account,
      tone: "success",
    });
    setDisconnecting(null);
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-fg">GitHub connection</h3>
            <Badge tone="success">Connected for the whole organization</Badge>
          </div>
          <p className="text-ui text-fg-muted">
            Each project of <span translate="no">{organizationName}</span> sees these installations
            and links its own repositories. To add or remove repositories, change each installation
            on GitHub.
          </p>
        </div>
        <span className="flex flex-wrap items-center gap-2">
          {existingUrl ? (
            <Button
              size="sm"
              disabled={restricted}
              onClick={() => window.location.assign(existingUrl)}
            >
              Use an existing installation
            </Button>
          ) : null}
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
        </span>
      </div>
      {installUrl ? <p className="text-xs text-fg-subtle">{GITHUB_PAGE_HELP}</p> : null}
      <ul className="divide-y divide-line rounded-lg border border-line bg-raised">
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
              {isAdmin ? (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={restricted}
                  onClick={() => setDisconnecting(installation)}
                >
                  Disconnect
                </Button>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={disconnecting !== null}
        onOpenChange={(open) => {
          if (!open) setDisconnecting(null);
        }}
        title={`Disconnect ${disconnecting?.account ?? "this installation"}?`}
        description={`No project of ${organizationName} can link its repositories any more. Ratel refuses while a project links one: unlink it there first. The App stays installed on GitHub.`}
        confirmLabel="Disconnect"
        onConfirm={disconnect}
      />
    </div>
  );
}
