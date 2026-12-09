import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Callout } from "@ratel/design-system/states";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { LocalMembers } from "@/components/console/org/LocalMembers";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { composition, OSS_EDITION } from "@/lib/composition";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";
import { listMembers } from "@/lib/views/members/actions";

export const metadata = { title: "Members" };

/**
 * Who is in the organization: the edition's page where it has one (Cloud), the open-source
 * login's Members (ADR-0023) in the open-source edition, and a 404 otherwise.
 */
export default async function OrganizationMembersPage({
  params,
}: {
  params: Promise<{ orgSlug: string }>;
}) {
  const [{ orgSlug }, ui] = await Promise.all([params, composition.ui?.()]);
  const Members = ui?.MembersPage;
  if (Members) {
    return (
      <Suspense fallback={<OrgSkeleton variant="members" />}>
        <Members slug={orgSlug} />
      </Suspense>
    );
  }
  if (composition.edition !== OSS_EDITION) notFound();
  const scope = await requireOrganizationScope(orgSlug);
  const result = await listMembers({ role: scope.role, accountId: scope.user.id });
  return (
    <Page>
      <PageHeader title="Members" />
      <PageBody>
        {result.ok ? (
          <LocalMembers
            slug={orgSlug}
            members={result.members}
            invites={result.invites.map((invite) => ({
              id: invite.id,
              role: invite.role,
              expiresAt: invite.expiresAt.toISOString(),
            }))}
          />
        ) : (
          <Callout tone="info">{result.message}</Callout>
        )}
      </PageBody>
    </Page>
  );
}
