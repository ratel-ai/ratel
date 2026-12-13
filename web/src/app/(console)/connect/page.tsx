import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ConnectDevicePanel } from "@/components/console/connect/ConnectDevicePanel";
import { ConnectSkeleton } from "@/components/console/connect/ConnectSkeleton";
import { CONNECT_PAGE_TITLE } from "@/components/console/connect/copy";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { parseProjectName } from "@/lib/console/connect/codes";
import { readPendingDevice } from "@/lib/console/connect/console";
import { connectConsoleDeps } from "@/lib/console/connect/wiring";
import { dbConfigured } from "@/lib/platform/db/request";
import { organizationIdsWithFeature } from "@/lib/platform/experimental-features";
import { listProjectsForOrganizations } from "@/lib/platform/projects/queries";
import { getSessionContext } from "@/lib/platform/session";

export const metadata = { title: CONNECT_PAGE_TITLE };

type ConnectPageProps = {
  searchParams: Promise<{
    code?: string | string[];
    project?: string | string[];
    name?: string | string[];
  }>;
};

/**
 * /connect: the device flow's approval (`ratel connect` without a code). The person checks the code
 * their terminal shows, picks a project or names a new one (prefilled with the `name` the CLI
 * suggests), and approves or denies. Off (`agentConnect`) for all of
 * the person's organizations, it is the console's not-found page.
 */
export default function ConnectPage(props: ConnectPageProps) {
  return (
    <Suspense fallback={<ConnectSkeleton />}>
      <ConnectPageContent {...props} />
    </Suspense>
  );
}

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

async function ConnectPageContent({ searchParams }: ConnectPageProps) {
  if (!(await dbConfigured())) {
    return (
      <DatabaseUnavailable title={CONNECT_PAGE_TITLE}>
        Devices can be connected once setup finishes.
      </DatabaseUnavailable>
    );
  }
  const session = await getSessionContext();
  if (!session) notFound();
  const organizations = session.memberships.map((membership) => membership.organization);
  const enabled = await organizationIdsWithFeature("agentConnect", organizations);
  if (enabled.length === 0) notFound();

  const params = await searchParams;
  const code = one(params.code) ?? "";
  const [projects, device] = await Promise.all([
    listProjectsForOrganizations(enabled),
    code ? readPendingDevice(code, connectConsoleDeps()) : Promise.resolve(null),
  ]);
  const names = new Map(organizations.map((organization) => [organization.id, organization.name]));
  const several = enabled.length > 1;
  return (
    <ConnectDevicePanel
      code={code}
      device={device}
      projects={projects.map((project) => ({
        id: project.id,
        name: project.name,
        group: several ? names.get(project.organizationId) : undefined,
        sample: project.isDemo,
      }))}
      initialProjectId={one(params.project) ?? null}
      suggestedName={parseProjectName(one(params.name)) ?? ""}
      organizations={enabled.map((id) => ({ id, name: names.get(id) ?? id }))}
    />
  );
}
