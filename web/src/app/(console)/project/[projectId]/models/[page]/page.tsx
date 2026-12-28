import { Page } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import type { Metadata } from "next";
import { Suspense } from "react";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import {
  EditionPageActions,
  EditionPageDescription,
  type EditionPageParams,
  EditionPageTitle,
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
 *
 * Synchronous: the page draws its header (the edition page's title, sentence and actions, each in a
 * small Suspense, since they follow the key), then the edition's body in a Suspense whose fallback
 * is the edition's skeleton, so a click shows the header before any read.
 */
export default function EditionProjectRoute({ params }: { params: EditionPageParams }) {
  return (
    <Page>
      <ConsoleHeader
        title={
          <Suspense fallback={<TextPlaceholder className="w-32" />}>
            <EditionPageTitle params={params} />
          </Suspense>
        }
        description={
          <Suspense fallback={<TextPlaceholder className="w-96" />}>
            <EditionPageDescription params={params} />
          </Suspense>
        }
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-20" />}>
            <EditionPageActions params={params} />
          </Suspense>
        }
      />
      <Suspense fallback={<EditionProjectSkeleton />}>
        <EditionProjectContent params={params} />
      </Suspense>
    </Page>
  );
}
