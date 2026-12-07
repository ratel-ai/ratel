import { notFound } from "next/navigation";
import { PiiRedactionSection } from "@/components/console/settings/PiiRedactionSection";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { piiRedactionOffForAll, piiRedactionOn } from "@/lib/platform/pii-redaction-flag";

export const dynamic = "force-dynamic";
export const metadata = { title: "Privacy" };

/** Settings > Privacy: what the project redacts before its telemetry is stored. */
export default async function PrivacySettingsPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  if (!isDbConfigured()) {
    return (
      <DatabaseUnavailable title="Settings">
        Privacy settings become available once setup finishes.
      </DatabaseUnavailable>
    );
  }
  // Off for every project: 404 before any project is read.
  if (piiRedactionOffForAll()) notFound();
  const scope = await requireProjectScope((await params).projectId);
  const available = await piiRedactionOn({
    projectId: scope.project.id,
    organizationId: scope.organization.id,
  });
  if (!available) notFound();
  return <PiiRedactionSection scope={scope} />;
}
