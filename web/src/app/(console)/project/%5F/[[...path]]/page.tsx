import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { LAST_PROJECT_COOKIE } from "@/lib/console/scope/cookie";
import { type RouteSearchParams, sentinelDestination } from "@/lib/console/scope/sentinel";
import { dbConfigured } from "@/lib/platform/db/request";
import { getSessionContext } from "@/lib/platform/session";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export default async function ProjectSentinelPage({
  params,
  searchParams,
}: {
  params: Promise<{ path?: string[] }>;
  searchParams: Promise<RouteSearchParams>;
}) {
  if (!(await dbConfigured())) redirect("/organizations");

  const [cookieStore, { path }, query, context] = await Promise.all([
    cookies(),
    params,
    searchParams,
    getSessionContext(),
  ]);
  if (!context) redirect("/");
  redirect(
    await sentinelDestination(
      cookieStore.get(LAST_PROJECT_COOKIE)?.value,
      path,
      query,
      context.user.id,
    ),
  );
}
