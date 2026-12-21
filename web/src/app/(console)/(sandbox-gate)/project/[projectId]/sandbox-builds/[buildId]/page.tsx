import { Page, PageBody } from "@ratel/design-system/page-header";
import { TextPlaceholder } from "@ratel/design-system/states";
import { notFound } from "next/navigation";
import { cache, Suspense } from "react";
import { BuildProgress } from "@/components/console/sandboxes/create/BuildProgress";
import { SandboxBuildSkeleton } from "@/components/console/sandboxes/SandboxesSkeletons";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { FeatureOffNotice } from "@/components/console/shell/FeatureOff";
import { sandboxesCrumbs } from "@/lib/console/crumbs";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { organizationSettingsRoot } from "@/lib/console/settings/tabs";
import { dbConfigured } from "@/lib/platform/db/request";
import { showsTurnOnState } from "@/lib/platform/experimental-features";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import { buildStages, getSandboxBuild, slackNotifyOptions } from "@/lib/views/repositories";
import { sandboxesEnabledForProject } from "@/lib/views/sandboxes/gate";
import { sandboxHref } from "@/lib/views/sandboxes/paths";

export const metadata = { title: "Build · Sandboxes" };

type SandboxBuildPageProps = {
  params: Promise<{ projectId: string; buildId: string }>;
};

type BuildIds = { projectId: string; buildId: string };

/**
 * The build page of a simulated agent: its stages and the notify card.
 *
 * Synchronous: the header (the crumb to Sandboxes at once, the build's name in a small Suspense)
 * and the body in its own, so a click shows the header before any read.
 */
export default function SandboxBuildPage({ params }: SandboxBuildPageProps) {
  return (
    <Page>
      <ConsoleHeader
        crumbs={sandboxesCrumbs()}
        title={
          <Suspense fallback={<TextPlaceholder className="w-56" />}>
            {params.then((ids) => (
              <BuildName {...ids} />
            ))}
          </Suspense>
        }
      />
      <Suspense fallback={<SandboxBuildSkeleton />}>
        {params.then((ids) => (
          <BuildBody {...ids} />
        ))}
      </Suspense>
    </Page>
  );
}

/**
 * The build, once per request (the title and the body read it). Without the flag or a database,
 * the notice the body shows in its place.
 */
const readBuild = cache(async (projectId: string, buildId: string) => {
  // The gate layout's notFound() streams after the shell while this page renders beside it, so
  // the page checks the gate itself before it loads anything.
  if (!(await sandboxesEnabledForProject(projectId).catch(() => false))) {
    if (!showsTurnOnState("evals")) notFound();
    return { unavailable: <FeatureOffNotice flag="evals" /> };
  }
  if (!(await dbConfigured())) {
    return {
      unavailable: (
        <DatabaseUnavailableNotice>
          Sandboxes become available once setup finishes.
        </DatabaseUnavailableNotice>
      ),
    };
  }
  const scope = await requireProjectScope(projectId);
  const build = await getSandboxBuild(scope.project.id, buildId, scope.user.externalId);
  if (!build) notFound();
  return { scope, build };
});

async function BuildName({ projectId, buildId }: BuildIds) {
  const read = await readBuild(projectId, buildId);
  return "unavailable" in read ? "Build" : read.build.name;
}

async function BuildBody({ projectId, buildId }: BuildIds) {
  const read = await readBuild(projectId, buildId);
  if ("unavailable" in read) return <PageBody>{read.unavailable}</PageBody>;
  const { scope, build } = read;
  const [slack, restricted] = await Promise.all([
    slackNotifyOptions(scope.project.id, scope.user.externalId),
    isRestrictedBySupportSession(),
  ]);
  return (
    <BuildProgress
      projectId={scope.project.id}
      build={build}
      stages={buildStages(build)}
      slack={slack}
      slackSettingsHref={
        scope.role === "admin" ? `${organizationSettingsRoot(scope.organization.slug)}/slack` : null
      }
      sandboxHref={build.sandboxName ? sandboxHref(scope.project.id, build.sandboxName) : null}
      canWrite={!restricted}
    />
  );
}
