import { notFound } from "next/navigation";
import { Suspense } from "react";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import {
  type RatelCloudProjectRow,
  RatelCloudSettings,
} from "@/components/console/settings/RatelCloudSettings";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { listProjectsForOrganization } from "@/lib/platform/projects/queries";
import { isRestrictedBySupportSession } from "@/lib/platform/support-session";
import {
  loadRatelCloudSimulated,
  RATEL_CLOUD_SIMULATED_DISCLOSURE,
  RATEL_CLOUD_SIMULATED_TITLE,
} from "@/lib/views/repositories";
import { ratelCloudStatus } from "@/lib/views/sandboxes/ratel-cloud-status";

export const metadata = { title: "Ratel Cloud" };

type OrganizationRatelCloudPageProps = {
  params: Promise<{ orgSlug: string }>;
};

/**
 * The connection of this install to Ratel Cloud, for each member; a 404 in the Cloud composition.
 * With the key, the switch `Use Ratel Cloud for simulated sandboxes` of each project; only an
 * admin changes it.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function OrganizationRatelCloudPage(props: OrganizationRatelCloudPageProps) {
  return (
    <Suspense fallback={<OrgSkeleton variant="settings" body />}>
      <OrganizationRatelCloudPageContent {...props} />
    </Suspense>
  );
}

async function OrganizationRatelCloudPageContent({ params }: OrganizationRatelCloudPageProps) {
  if (!(await dbConfigured()))
    return (
      <DatabaseUnavailableNotice>
        Ratel Cloud becomes available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  const { orgSlug } = await params;
  const scope = await requireOrganizationScope(orgSlug);
  const status = await ratelCloudStatus();
  if (!status.available) notFound();
  const projects =
    status.state === "not_configured" ? [] : await projectRows(scope.organization.id, scope.role);
  return (
    <RatelCloudSettings
      status={status}
      projects={projects}
      disclosure={RATEL_CLOUD_SIMULATED_DISCLOSURE}
      title={RATEL_CLOUD_SIMULATED_TITLE}
    />
  );
}

/** The organization's projects, each with its setting. */
async function projectRows(organizationId: string, role: string): Promise<RatelCloudProjectRow[]> {
  const restricted = await isRestrictedBySupportSession();
  return Promise.all(
    (await listProjectsForOrganization(organizationId)).map(async (project) => {
      const view = await loadRatelCloudSimulated(project.id);
      return {
        id: project.id,
        name: project.name,
        setting: view.setting,
        canWrite: role === "admin" && !restricted,
      };
    }),
  );
}
