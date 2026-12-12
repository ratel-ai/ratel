import { Page, PageHeader } from "@ratel/design-system/page-header";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BuildProgress } from "@/components/console/sandboxes/create/BuildProgress";
import { SandboxBuildSkeleton } from "@/components/console/sandboxes/SandboxesSkeletons";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { FeatureOff } from "@/components/console/shell/FeatureOff";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { organizationSettingsRoot } from "@/lib/console/settings/tabs";
import { dbConfigured } from "@/lib/platform/db/request";
import { showsTurnOnState } from "@/lib/platform/experimental-features";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import {
  buildStages,
  getSandboxBuild,
  repositoriesEnabledForProject,
  slackNotifyOptions,
} from "@/lib/views/repositories";
import { sandboxesEnabledForProject } from "@/lib/views/sandboxes/gate";
import { sandboxesHref, sandboxHref } from "@/lib/views/sandboxes/paths";

export const metadata = { title: "Build · Sandboxes" };

type SandboxBuildPageProps = {
  params: Promise<{ projectId: string; buildId: string }>;
};

/**
 * The build page of a simulated agent (`githubRepositories` on): its stages and the notify card.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function SandboxBuildPage(props: SandboxBuildPageProps) {
  return (
    <Suspense fallback={<SandboxBuildSkeleton />}>
      <SandboxBuildPageContent {...props} />
    </Suspense>
  );
}

async function SandboxBuildPageContent({ params }: SandboxBuildPageProps) {
  const { projectId, buildId } = await params;
  // The gate layout's notFound() streams after the shell while this page renders beside it, so
  // the page checks the gate itself before it loads anything.
  const [sandboxesOn, repositoriesOn] = await Promise.all([
    sandboxesEnabledForProject(projectId).catch(() => false),
    repositoriesEnabledForProject(projectId).catch(() => false),
  ]);
  if (!sandboxesOn) {
    if (!showsTurnOnState("evals")) notFound();
    return <FeatureOff flag="evals" />;
  }
  if (!repositoriesOn) {
    if (!showsTurnOnState("githubRepositories")) notFound();
    return <FeatureOff flag="githubRepositories" title="Sandboxes" />;
  }
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Sandboxes">
        Sandboxes become available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  const scope = await requireProjectScope(projectId);
  const build = await getSandboxBuild(scope.project.id, buildId, scope.user.externalId);
  if (!build) notFound();
  const [slack, restricted] = await Promise.all([
    slackNotifyOptions(scope.project.id, scope.user.externalId),
    isRestrictedBySupportSession(),
  ]);
  return (
    <Page>
      <PageHeader
        title={build.name}
        crumbs={[{ label: "Sandboxes", href: sandboxesHref(scope.project.id) }]}
      />
      <BuildProgress
        projectId={scope.project.id}
        build={build}
        stages={buildStages(build)}
        slack={slack}
        slackSettingsHref={
          scope.role === "admin"
            ? `${organizationSettingsRoot(scope.organization.slug)}/slack`
            : null
        }
        sandboxHref={build.sandboxName ? sandboxHref(scope.project.id, build.sandboxName) : null}
        canWrite={!restricted}
      />
    </Page>
  );
}
