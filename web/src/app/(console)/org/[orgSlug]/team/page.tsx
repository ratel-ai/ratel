import { notFound } from "next/navigation";
import { Suspense } from "react";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { composition } from "@/lib/composition";

export const metadata = { title: "Members" };

type OrganizationMembersPageProps = {
  params: Promise<{ orgSlug: string }>;
};

/**
 * Who is in the organization: the edition's page, where it has members; a 404 otherwise.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function OrganizationMembersPage(props: OrganizationMembersPageProps) {
  return (
    <Suspense fallback={<OrgSkeleton variant="members" />}>
      <OrganizationMembersPageContent {...props} />
    </Suspense>
  );
}

async function OrganizationMembersPageContent({ params }: OrganizationMembersPageProps) {
  const [{ orgSlug }, ui] = await Promise.all([params, composition.ui?.()]);
  const Members = ui?.MembersPage;
  if (!Members) notFound();
  return <Members slug={orgSlug} />;
}
