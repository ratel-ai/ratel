import { notFound } from "next/navigation";
import { Suspense } from "react";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { composition } from "@/lib/composition";

export const metadata = { title: "Danger zone" };

type OrganizationDangerPageProps = {
  params: Promise<{ orgSlug: string }>;
};

/**
 * Deleting the organization: the edition's page, where it has one; a 404 otherwise.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function OrganizationDangerPage(props: OrganizationDangerPageProps) {
  return (
    <Suspense fallback={<OrgSkeleton variant="danger" body />}>
      <OrganizationDangerPageContent {...props} />
    </Suspense>
  );
}

async function OrganizationDangerPageContent({ params }: OrganizationDangerPageProps) {
  const [{ orgSlug }, ui] = await Promise.all([params, composition.ui?.()]);
  const Danger = ui?.OrganizationDangerSettings;
  if (!Danger) notFound();
  return <Danger slug={orgSlug} />;
}
