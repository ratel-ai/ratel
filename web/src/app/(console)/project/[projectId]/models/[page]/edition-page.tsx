import { notFound } from "next/navigation";
import { composition } from "@/lib/composition";

export type EditionPageParams = Promise<{ projectId: string; page: string }>;

/** The edition's page for a key, where it has one. */
export async function editionPage(page: string) {
  const pages = (await composition.ui?.())?.ProjectPages;
  return pages && Object.hasOwn(pages, page) ? pages[page] : undefined;
}

/** The edition's page at its key; a 404 otherwise. */
export async function EditionProjectContent({ params }: { params: EditionPageParams }) {
  const { projectId, page } = await params;
  const entry = await editionPage(page);
  if (!entry) notFound();
  return <entry.Page projectId={projectId} />;
}

/**
 * What the route shows before it reads the key: the edition's skeleton (upstream's `ApiSkeleton`,
 * which draws the page's real header), so the project Overview's skeleton never flashes first.
 * Nothing without one. It reads no request data, so the App Shell carries it.
 */
export async function EditionProjectSkeleton() {
  const Skeleton = (await composition.ui?.())?.ProjectPageSkeleton;
  return Skeleton ? <Skeleton /> : null;
}
