import { redirect } from "next/navigation";
import { composition } from "@/lib/composition";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Organizations" };

/**
 * The edition's organizations directory, where it has several; with one organization the
 * organizations list is the console's entry.
 */
export default async function OrganizationsPage() {
  const Organizations = (await composition.ui?.())?.OrganizationsPage;
  if (!Organizations) redirect("/");
  return <Organizations />;
}
