import { Suspense } from "react";
import { RepositoriesSettings } from "@/components/console/repositories/RepositoriesSettings";
import { SettingsSkeleton } from "@/components/console/settings/SettingsSkeleton";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { getConfig } from "@/config";
import { COMMIT_DOCS, TRACES_DOCS } from "@/lib/console/docs-links";
import { projectRoot } from "@/lib/console/navigation";
import { offerFirstBuild, paneQuery, selectedPane } from "@/lib/console/repositories/page-model";
import { type ChecklistLine, statusChecklist } from "@/lib/console/repositories/status-checklist";
import { wizardHref } from "@/lib/console/sandboxes/create-wizard";
import { sandboxEntryWords } from "@/lib/console/sandboxes/entry-words";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import type { SearchParamsRecord } from "@/lib/console/settings/tabs";
import { projectSettingsRoot } from "@/lib/console/settings/tabs";
import { dbConfigured } from "@/lib/platform/db/request";
import { getLogger } from "@/lib/platform/logger";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { evalsEnabledForProject } from "@/lib/views/evals/gate";
import {
  existingInstallationLink,
  githubAppSetupView,
  installLink,
  listCodeAgents,
  listCodeMcpServers,
  listDetectionStatuses,
  listProjectRepositories,
  listSandboxBuilds,
  offeredInstallations,
  releaseServiceDeps,
  releasesFor,
  repositoryConnectionDeps,
  repositoryLinkDeps,
  repositoryStatusCounts,
  type SimulatedAgentView,
  simulatedOffer,
} from "@/lib/views/repositories";
import { installationSettingsUrl } from "@/lib/views/repositories/github/installation-url";

export const metadata = { title: "Repositories" };

const logger = getLogger("repositories/status-checklist");

type RepositoriesSettingsPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<SearchParamsRecord>;
};

/**
 * Settings > Repositories: connect GitHub, then the linked repositories with their code agents,
 * which a person corrects here, and the GitHub connection. The URL holds the open pane. Builds and
 * pull request checks live in Sandboxes; this page only offers the wizard before the first build.
 *
 * Synchronous: the project settings layout draws the header and the frame; the section loads in
 * its own Suspense.
 */
export default function RepositoriesSettingsPage({
  params,
  searchParams,
}: RepositoriesSettingsPageProps) {
  return (
    <Suspense fallback={<SettingsSkeleton variant="repositories" />}>
      {Promise.all([params, searchParams]).then(([{ projectId }, search]) => (
        <RepositoriesSettingsBody projectId={projectId} search={search} />
      ))}
    </Suspense>
  );
}

async function RepositoriesSettingsBody({
  projectId,
  search,
}: {
  projectId: string;
  search: SearchParamsRecord;
}) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailableNotice>
        Repositories become available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  }
  const scope = await requireProjectScope(projectId);
  const [
    repositories,
    codeAgents,
    detections,
    releases,
    builds,
    restricted,
    offer,
    mcpServers,
    evals,
  ] = await Promise.all([
    listProjectRepositories(scope.project.id, repositoryLinkDeps()),
    listCodeAgents(scope.project.id),
    listDetectionStatuses(scope.project.id),
    // RAT-2206: empty without a linked repository; a failed read hides the table.
    releasesFor(scope.project.id, releaseServiceDeps()).catch(() => []),
    listSandboxBuilds(scope.project.id),
    isRestrictedBySupportSession(),
    simulatedOffer(scope.project.id),
    listCodeMcpServers(scope.project.id),
    evalsEnabledForProject(scope.project.id),
  ]);
  const person = { projectId: scope.project.id, userId: scope.user.id };
  const offerId = typeof search.offer === "string" ? search.offer : null;
  const [installUrl, existingUrl, offered] = await Promise.all([
    installLink(person),
    existingInstallationLink(person),
    offerId ? offeredInstallations({ ...person, offerId }, repositoryConnectionDeps()) : null,
  ]);
  const appSetup = installUrl
    ? ({ kind: "ready" } as const)
    : await githubAppSetupView({
        projectId: scope.project.id,
        userId: scope.user.id,
        isAdmin: scope.role === "admin",
      });
  const installed = typeof search.installed === "string" ? Number(search.installed) : null;
  const pane = selectedPane(
    { repo: search.repo, view: search.view },
    repositories.linked.map((repository) => repository.repositoryId),
    repositories.available.map((repository) => repository.repositoryId),
  );
  const checklist =
    pane.kind === "repository"
      ? await repositoryChecklist({
          projectId: scope.project.id,
          repositoryId: pane.repositoryId,
          root: `${projectSettingsRoot(scope.project.id)}/repositories`,
          repositories,
          codeAgents,
          detection: detections[pane.repositoryId] ?? null,
          builds,
        })
      : null;
  const firstBuild = offerFirstBuild({
    linkedRepositories: repositories.linked.length,
    simulatedAgents: builds,
  });
  return (
    <RepositoriesSettings
      projectId={scope.project.id}
      root={`${projectSettingsRoot(scope.project.id)}/repositories`}
      repositories={repositories}
      agents={codeAgents}
      mcpServers={mcpServers}
      evals={evals}
      detections={detections}
      releases={releases}
      checklist={checklist}
      pane={pane}
      installUrl={installUrl}
      existingUrl={existingUrl}
      offer={offerId ? { id: offerId, installations: offered } : null}
      organizationName={scope.organization.name}
      isAdmin={scope.role === "admin"}
      appSetup={appSetup}
      appCreated={search.github_app === "created"}
      ownApp={getConfig().app.composition === "oss"}
      installed={installed !== null && Number.isSafeInteger(installed) ? installed : null}
      restricted={restricted}
      firstBuild={
        firstBuild
          ? {
              href: wizardHref(scope.project.id, "repository"),
              label: sandboxEntryWords(offer !== "none").firstAgent,
            }
          : null
      }
    />
  );
}

/**
 * The status checklist of the open repository: its counts, read only for this pane, then the
 * lines. A count that fails to read shows as `unknown` on its lines, never as a false ✗.
 */
async function repositoryChecklist(input: {
  projectId: string;
  repositoryId: number;
  root: string;
  repositories: Awaited<ReturnType<typeof listProjectRepositories>>;
  codeAgents: Awaited<ReturnType<typeof listCodeAgents>>;
  detection: Awaited<ReturnType<typeof listDetectionStatuses>>[number] | null;
  builds: readonly SimulatedAgentView[];
}): Promise<ChecklistLine[] | null> {
  const { projectId, repositoryId, repositories, codeAgents } = input;
  const repository = repositories.linked.find((one) => one.repositoryId === repositoryId);
  if (!repository) return null;
  const installation =
    repositories.installations.find((one) => one.installationId === repository.installationId) ??
    null;
  const agents = codeAgents.agents.filter((agent) => agent.repositoryId === repositoryId);
  const ids = new Set(agents.map((agent) => agent.id));
  const agentKeys = agents.flatMap((agent) => (agent.link ? [agent.link.agentKey] : []));
  const counts = await repositoryStatusCounts({ projectId, repositoryId, agentKeys }).catch(
    (error: unknown) => {
      logger.error({ err: error, projectId, repositoryId }, "status counts failed");
      return null;
    },
  );
  return statusChecklist({
    now: new Date(),
    installation: installation
      ? { account: installation.account, reachable: installation.reachable }
      : null,
    detection: input.detection,
    agents,
    agentKeys: codeAgents.agentKeys.length,
    counts,
    versions: input.builds.filter((build) => ids.has(build.codeAgentId) && build.active !== null)
      .length,
    links: {
      manageGitHub: installation ? installationSettingsUrl(installation) : null,
      connection: `${input.root}${paneQuery({ kind: "connection" })}`,
      tracesDocs: TRACES_DOCS,
      commitDocs: COMMIT_DOCS,
      evals: `${projectRoot(projectId)}/evals`,
      sandboxes: wizardHref(projectId, "repository"),
    },
  });
}
