import { notFound } from "next/navigation";
import { cache } from "react";
import { sentimentPageScope } from "@/lib/views/traces/sentiment/page-scope";

/**
 * The project and its organization, once per request (React `cache`), or the console's not-found
 * page while `sentimentAnalysis` is off for them. The group's layout reads it before the page's
 * header draws, and the page reads it again for its data, since a page streams beside its layouts.
 */
export const readSentimentScope = cache(async (projectId: string) => {
  const scope = await sentimentPageScope(projectId);
  if (!scope) notFound();
  return scope;
});
