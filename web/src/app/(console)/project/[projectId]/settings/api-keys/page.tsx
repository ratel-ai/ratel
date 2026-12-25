import { Suspense } from "react";
import { ApiKeysSettings } from "@/components/console/settings/ApiKeysSettings";
import { SettingsSkeleton } from "@/components/console/settings/SettingsSkeleton";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { dbConfigured } from "@/lib/platform/db/request";

export const metadata = { title: "API keys" };

type ScopedApiKeysPageProps = {
  params: Promise<{ projectId: string }>;
};

/** Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once. */
export default function ScopedApiKeysPage(props: ScopedApiKeysPageProps) {
  return (
    <Suspense fallback={<SettingsSkeleton variant="api-keys" />}>
      <ScopedApiKeysPageContent {...props} />
    </Suspense>
  );
}

async function ScopedApiKeysPageContent({ params }: ScopedApiKeysPageProps) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailableNotice>
        API keys become available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  }
  const { projectId } = await params;
  return <ApiKeysSettings projectId={projectId} />;
}
