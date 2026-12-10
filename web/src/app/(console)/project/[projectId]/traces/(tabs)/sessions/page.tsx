import { redirect } from "next/navigation";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata = { title: "Sessions" };

/**
 * The old Sessions tab address (RC-472). RC-503: Sessions is now the first
 * tab of Traces, so this sends there with the query.
 */
export default async function TracesSessionsTabPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { projectId } = await params;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(await searchParams))
    for (const item of [value ?? []].flat()) query.append(key, item);
  const text = query.toString();
  redirect(`/project/${encodeURIComponent(projectId)}/traces${text ? `?${text}` : ""}`);
}
