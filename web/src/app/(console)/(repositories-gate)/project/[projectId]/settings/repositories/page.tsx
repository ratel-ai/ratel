import { notFound } from "next/navigation";
import { Suspense } from "react";
import { RepositoriesSettings } from "@/components/console/repositories/RepositoriesSettings";
import { SettingsSkeleton } from "@/components/console/settings/SettingsSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { getConfig } from "@/config";
import { offerFirstBuild, selectedPane } from "@/lib/console/repositories/page-model";
import { wizardHref } from "@/lib/console/sandboxes/create-wizard";
import { sandboxEntryWords } from "@/lib/console/sandboxes/entry-words";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import type { SearchParamsRecord } from "@/lib/console/settings/tabs";
import { projectSettingsRoot } from "@/lib/console/settings/tabs";
import { dbConfigured } from "@/lib/platform/db/request";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import {
  githubAppSetupView,
  installLink,
  listCodeAgents,
  listDetectionStatuses,
  listProjectRepositories,
  listSandboxBuilds,
  repositoriesEnabledForProject,
  repositoryLinkDeps,
  simulatedOffer,
} from "@/lib/views/repositories";

export const metadata = { title: "Repositories" };

type RepositoriesSettingsPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<SearchParamsRecord>;
};

/**
 * Settings > Repositories: connect GitHub, then the linked repositories with their code agents,
 * which a person corrects here, and the GitHub connection. The URL holds the open pane. Builds and
 * pull request checks live in Sandboxes; this page only offers the wizard before the first build.
 * With `githubRepositories` off it shows the not-found page.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function RepositoriesSettingsPage(props: RepositoriesSettingsPageProps) {
  return (
    <Suspense fallback={<SettingsSkeleton variant="repositories" />}>
      <RepositoriesSettingsPageContent {...props} />
    </Suspense>
  );
}

async function RepositoriesSettingsPageContent({
  params,
  searchParams,
}: RepositoriesSettingsPageProps) {
  const [{ projectId }, search] = await Promise.all([params, searchParams]);
  // The gate layout's notFound() streams after the shell while this page renders beside it, so
  // the page checks the gate itself before it loads anything.
  if (!(await repositoriesEnabledForProject(projectId).catch(() => false))) notFound();
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Settings">
        Repositories become available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  const scope = await requireProjectScope(projectId);
  const [repositories, codeAgents, detections, builds, restricted, offer] = await Promise.all([
    listProjectRepositories(scope.project.id, repositoryLinkDeps()),
    listCodeAgents(scope.project.id),
    listDetectionStatuses(scope.project.id),
    listSandboxBuilds(scope.project.id),
    isRestrictedBySupportSession(),
    simulatedOffer(scope.project.id),
  ]);
  const installUrl = await installLink({ projectId: scope.project.id, userId: scope.user.id });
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
      detections={detections}
      pane={pane}
      installUrl={installUrl}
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
