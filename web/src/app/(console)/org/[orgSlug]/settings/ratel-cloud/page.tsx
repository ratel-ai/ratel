import { notFound } from "next/navigation";
import { RatelCloudSettings } from "@/components/console/settings/RatelCloudSettings";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";
import { isDbConfigured } from "@/lib/platform/db/client";
import { ratelCloudStatus } from "@/lib/views/sandboxes/ratel-cloud-status";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ratel Cloud" };

/** The connection of this install to Ratel Cloud, for each member; a 404 in the Cloud composition. */
export default async function OrganizationRatelCloudPage({
  params,
}: {
  params: Promise<{ orgSlug: string }>;
}) {
  if (!isDbConfigured())
    return (
      <DatabaseUnavailable title="Settings">
        Ratel Cloud becomes available once setup finishes.
      </DatabaseUnavailable>
    );
  const { orgSlug } = await params;
  await requireOrganizationScope(orgSlug);
  const status = await ratelCloudStatus();
  if (!status.available) notFound();
  return <RatelCloudSettings status={status} />;
}
