import { Suspense } from "react";
import { DangerSettings } from "@/components/console/settings/DangerSettings";
import { SettingsSkeleton } from "@/components/console/settings/SettingsSkeleton";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { dbConfigured } from "@/lib/platform/db/request";

export const metadata = { title: "Danger zone" };

type ScopedProjectDangerPageProps = {
  params: Promise<{ projectId: string }>;
};

/** Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once. */
export default function ScopedProjectDangerPage(props: ScopedProjectDangerPageProps) {
  return (
    <Suspense fallback={<SettingsSkeleton variant="danger" />}>
      <ScopedProjectDangerPageContent {...props} />
    </Suspense>
  );
}

async function ScopedProjectDangerPageContent({ params }: ScopedProjectDangerPageProps) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailableNotice>
        Settings become available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  }
  const { projectId } = await params;
  return <DangerSettings projectId={projectId} />;
}
