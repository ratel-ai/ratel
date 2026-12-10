import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ModelSettingsView } from "@/components/console/org/ModelSettings";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { composition } from "@/lib/composition";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";
import { canCheckModels, loadModelSettings, OSS_EDITION } from "@/lib/console/settings/models";

export const metadata = { title: "Models" };

type OrganizationModelsPageProps = {
  params: Promise<{ orgSlug: string }>;
};

/**
 * The deployment's models (ADR-0018 §13): read-only, the open-source edition's.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function OrganizationModelsPage(props: OrganizationModelsPageProps) {
  return (
    <Suspense fallback={<OrgSkeleton variant="settings" body />}>
      <OrganizationModelsPageContent {...props} />
    </Suspense>
  );
}

async function OrganizationModelsPageContent({ params }: OrganizationModelsPageProps) {
  if (composition.edition !== OSS_EDITION) notFound();
  const { orgSlug } = await params;
  const { role } = await requireOrganizationScope(orgSlug);
  const settings = await loadModelSettings();
  return (
    <ModelSettingsView
      slug={orgSlug}
      settings={settings}
      now={new Date()}
      canCheck={canCheckModels(role)}
    />
  );
}
