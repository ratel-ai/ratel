import { Page, PageBody } from "@ratel/design-system/page-header";
import { Callout, Skeleton } from "@ratel/design-system/states";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { LocalMembers } from "@/components/console/org/LocalMembers";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { composition, OSS_EDITION } from "@/lib/composition";
import { requireOrganizationScope } from "@/lib/console/scope/organization-scope";
import { listMembers } from "@/lib/views/members/actions";

export const metadata = { title: "Members" };

type OrganizationMembersPageProps = {
  params: Promise<{ orgSlug: string }>;
};

/**
 * Who is in the organization: the edition's page where it has one (Cloud), the open-source
 * login's Members (ADR-0027) in the open-source edition, and a 404 otherwise.
 *
 * Synchronous: the page draws its header (the edition's actions in a small Suspense), then the
 * members in a Suspense, so a click shows the header before any read. The edition's page draws only
 * the body.
 */
export default function OrganizationMembersPage({ params }: OrganizationMembersPageProps) {
  return (
    <Page>
      <ConsoleHeader
        title="Members"
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-36" />}>
            {params.then(({ orgSlug }) => (
              <MembersActions slug={orgSlug} />
            ))}
          </Suspense>
        }
      />
      <Suspense fallback={<OrgSkeleton variant="members" body />}>
        {params.then(({ orgSlug }) => (
          <MembersBody slug={orgSlug} />
        ))}
      </Suspense>
    </Page>
  );
}

async function MembersActions({ slug }: { slug: string }) {
  const Actions = (await composition.ui?.())?.MembersPageActions;
  return Actions ? <Actions slug={slug} /> : null;
}

async function MembersBody({ slug: orgSlug }: { slug: string }) {
  const Members = (await composition.ui?.())?.MembersPage;
  if (Members) return <Members slug={orgSlug} />;
  if (composition.edition !== OSS_EDITION) notFound();
  const scope = await requireOrganizationScope(orgSlug);
  const result = await listMembers({ role: scope.role, accountId: scope.user.id });
  return (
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
  );
}
