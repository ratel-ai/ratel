import { notFound } from "next/navigation";
import { Suspense } from "react";
import { OrgSkeleton } from "@/components/console/org/OrgSkeleton";
import { composition } from "@/lib/composition";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Danger zone" };

/** Deleting the organization: the edition's page, where it has one; a 404 otherwise. */
export default async function OrganizationDangerPage({
  params,
}: {
  params: Promise<{ orgSlug: string }>;
}) {
  const [{ orgSlug }, ui] = await Promise.all([params, composition.ui?.()]);
  const Danger = ui?.OrganizationDangerSettings;
  if (!Danger) notFound();
  return (
    <Suspense fallback={<OrgSkeleton variant="danger" body />}>
      <Danger slug={orgSlug} />
    </Suspense>
  );
}
