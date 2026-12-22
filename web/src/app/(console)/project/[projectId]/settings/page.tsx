import { cacheLife } from "next/cache";
import { type ReactNode, Suspense } from "react";
import {
  EditionGeneralSettings,
  EditionGeneralSettingsOnNavigation,
} from "@/components/console/settings/EditionGeneralSettings";
import { GeneralSettings } from "@/components/console/settings/GeneralSettings";
import { SettingsSkeleton } from "@/components/console/settings/SettingsSkeleton";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { CLIENT_CACHE_LIFE, clientCacheOn } from "@/lib/console/client-cache";
import { dbConfigured } from "@/lib/platform/db/request";

/** Partial Prefetching for this page alone: a `<Link prefetch>` to it carries its content. */
export const prefetch = "partial";

export const metadata = { title: "Project settings" };

type ProjectSettingsPageProps = {
  params: Promise<{ projectId: string }>;
};

/** Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once. */
export default function ProjectSettingsPage(props: ProjectSettingsPageProps) {
  return (
    <Suspense fallback={<SettingsSkeleton variant="general" />}>
      <ProjectSettingsPageContent {...props} />
    </Suspense>
  );
}

async function ProjectSettingsPageContent({ params }: ProjectSettingsPageProps) {
  const { projectId } = await params;
  if (await clientCacheOn({ projectId })) {
    return (
      <PrivateGeneralSettings projectId={projectId}>
        <EditionGeneralSettingsOnNavigation projectId={projectId} />
      </PrivateGeneralSettings>
    );
  }
  return (
    <ProjectGeneralSettings projectId={projectId}>
      <EditionGeneralSettings projectId={projectId} />
    </ProjectGeneralSettings>
  );
}

/** The page from a private cache (`clientCache`): a prefetch carries it, the browser reuses it. */
async function PrivateGeneralSettings({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  "use cache: private";
  cacheLife(CLIENT_CACHE_LIFE);
  return <ProjectGeneralSettings projectId={projectId}>{children}</ProjectGeneralSettings>;
}

async function ProjectGeneralSettings({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title="Settings">
        Settings become available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  return <GeneralSettings projectId={projectId}>{children}</GeneralSettings>;
}
