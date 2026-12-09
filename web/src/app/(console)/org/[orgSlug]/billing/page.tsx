import { notFound } from "next/navigation";
import { Suspense } from "react";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { composition } from "@/lib/composition";

export const metadata = { title: "Billing" };

type OrganizationBillingRouteProps = {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * The organization's plan and credits: the edition's page, where it has one; a 404 otherwise.
 *
 * Synchronous, so the prefetched App Shell carries its skeleton and a click shows it at once.
 */
export default function OrganizationBillingRoute(props: OrganizationBillingRouteProps) {
  return (
    <Suspense fallback={<OrgSkeleton variant="billing" />}>
      <OrganizationBillingRouteContent {...props} />
    </Suspense>
  );
}

async function OrganizationBillingRouteContent({
  params,
  searchParams,
}: OrganizationBillingRouteProps) {
  const [{ orgSlug }, ui] = await Promise.all([params, composition.ui?.()]);
  const Billing = ui?.OrganizationBillingPage;
  if (!Billing) notFound();
  return <Billing slug={orgSlug} searchParams={searchParams} />;
}
