import type { Metadata } from "next";
import { Suspense } from "react";
import {
  type EditionPageParams,
  EditionProjectContent,
  EditionProjectSkeleton,
  editionPage,
} from "./edition-page";

export async function generateMetadata({
  params,
}: {
  params: EditionPageParams;
}): Promise<Metadata> {
  const { page } = await params;
  return { title: (await editionPage(page))?.title };
}

/**
 * `/project/<id>/models/<key>`: the edition's page for that key, where it has one; a 404 otherwise.
 * Synchronous, so the prefetched App Shell carries the edition's skeleton and a click shows it at once.
 */
export default function EditionProjectRoute(props: { params: EditionPageParams }) {
  return (
    <Suspense fallback={<EditionProjectSkeleton />}>
      <EditionProjectContent {...props} />
    </Suspense>
  );
}
