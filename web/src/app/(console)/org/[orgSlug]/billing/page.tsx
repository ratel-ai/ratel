import { Page } from "@ratel/design-system/page-header";
import { TextPlaceholder } from "@ratel/design-system/states";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { composition } from "@/lib/composition";

export const metadata = { title: "Billing" };

type OrganizationBillingRouteProps = {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

/**
 * The organization's plan and credits: the edition's page, where it has one; a 404 otherwise.
 *
 * Synchronous: the page draws its header (the edition's plan sentence in a small Suspense), then
 * the edition's body in a Suspense, so a click shows the header before any read.
 */
export default function OrganizationBillingRoute({
  params,
  searchParams,
}: OrganizationBillingRouteProps) {
  return (
    <Page>
      <ConsoleHeader
        title="Billing"
        description={
          <Suspense
            fallback={
              <>
                <TextPlaceholder className="w-28" /> is on the <TextPlaceholder className="w-12" />{" "}
                plan.
              </>
            }
          >
            {params.then(({ orgSlug }) => (
              <BillingDescription slug={orgSlug} searchParams={searchParams} />
            ))}
          </Suspense>
        }
      />
      <Suspense fallback={<OrgSkeleton variant="billing" body />}>
        {params.then(({ orgSlug }) => (
          <BillingBody slug={orgSlug} searchParams={searchParams} />
        ))}
      </Suspense>
    </Page>
  );
}

async function BillingDescription({
  slug,
  searchParams,
}: {
  slug: string;
  searchParams: OrganizationBillingRouteProps["searchParams"];
}) {
  const Description = (await composition.ui?.())?.OrganizationBillingDescription;
  return Description ? <Description slug={slug} searchParams={searchParams} /> : null;
}

async function BillingBody({
  slug,
  searchParams,
}: {
  slug: string;
  searchParams: OrganizationBillingRouteProps["searchParams"];
}) {
  const Billing = (await composition.ui?.())?.OrganizationBillingPage;
  if (!Billing) notFound();
  return <Billing slug={slug} searchParams={searchParams} />;
}
