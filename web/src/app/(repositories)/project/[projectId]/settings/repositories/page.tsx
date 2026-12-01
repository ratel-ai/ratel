import { RepositoriesSettings } from "@/components/console/repositories/RepositoriesSettings";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { projectRoot } from "@/lib/console/navigation";
import { offerFirstBuild, selectedPane } from "@/lib/console/repositories/page-model";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import type { SearchParamsRecord } from "@/lib/console/settings/tabs";
import { projectSettingsRoot } from "@/lib/console/settings/tabs";
import { isDbConfigured } from "@/lib/platform/db/client";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import {
  installLink,
  listCodeAgents,
  listProjectRepositories,
  listSandboxBuilds,
  repositoryLinkDeps,
} from "@/lib/views/repositories";

export const metadata = { title: "Repositories" };

/**
 * Settings > Repositories: connect GitHub, then the linked repositories with their code agents,
 * which a person corrects here, and the GitHub connection. The URL holds the open pane. Builds and
 * pull request checks live in Sandboxes; this page only offers the wizard before the first build.
 * The layout answers 404 with `githubRepositories` off.
 */
export default async function RepositoriesSettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<SearchParamsRecord>;
}) {
  if (!isDbConfigured()) {
    return (
      <DatabaseUnavailable title="Settings">
        Repositories become available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  const [{ projectId }, search] = await Promise.all([params, searchParams]);
  const scope = await requireProjectScope(projectId);
  const [repositories, codeAgents, builds, restricted] = await Promise.all([
    listProjectRepositories(scope.project.id, repositoryLinkDeps()),
    listCodeAgents(scope.project.id),
    listSandboxBuilds(scope.project.id),
    isRestrictedBySupportSession(),
  ]);
  const installed = typeof search.installed === "string" ? Number(search.installed) : null;
  const pane = selectedPane(
    { repo: search.repo, view: search.view },
    repositories.linked.map((repository) => repository.repositoryId),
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
      pane={pane}
      installUrl={installLink({ projectId: scope.project.id, userId: scope.user.id })}
      installed={installed !== null && Number.isSafeInteger(installed) ? installed : null}
      restricted={restricted}
      firstBuildHref={
        firstBuild ? `${projectRoot(scope.project.id)}/sandboxes/new/repository` : null
      }
    />
  );
}
