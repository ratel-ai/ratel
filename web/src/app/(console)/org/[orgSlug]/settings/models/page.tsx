import { notFound } from "next/navigation";
import { ModelSettingsView } from "@/components/console/org/ModelSettings";
import { composition } from "@/lib/composition";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";
import { canCheckModels, loadModelSettings, OSS_EDITION } from "@/lib/console/settings/models";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Models" };

/** The deployment's models (ADR-0018 §13): read-only, the open-source edition's. */
export default async function OrganizationModelsPage({
  params,
}: {
  params: Promise<{ orgSlug: string }>;
}) {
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
