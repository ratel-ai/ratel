import { Page, PageHeader } from "@ratel/design-system/page-header";
import { notFound } from "next/navigation";
import { BuildProgress } from "@/components/console/sandboxes/create/BuildProgress";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { FeatureOff } from "@/components/console/shell/FeatureOff";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { organizationSettingsRoot } from "@/lib/console/settings/tabs";
import { isDbConfigured } from "@/lib/platform/db/client";
import { showsTurnOnState } from "@/lib/platform/experimental-features";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import {
  buildStages,
  getSandboxBuild,
  repositoriesEnabledForProject,
  slackNotifyOptions,
} from "@/lib/views/repositories";
import { sandboxesHref, sandboxHref } from "@/lib/views/sandboxes/paths";

export const dynamic = "force-dynamic";
export const metadata = { title: "Build · Sandboxes" };

/** The build page of a simulated agent (`githubRepositories` on): its stages and the notify card. */
export default async function SandboxBuildPage({
  params,
}: {
  params: Promise<{ projectId: string; buildId: string }>;
}) {
  const { projectId, buildId } = await params;
  if (!(await repositoriesEnabledForProject(projectId).catch(() => false))) {
    if (!showsTurnOnState("githubRepositories")) notFound();
    return <FeatureOff flag="githubRepositories" title="Sandboxes" />;
  }
  if (!isDbConfigured()) {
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
