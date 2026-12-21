import { notFound } from "next/navigation";
import { composition } from "@/lib/composition";

export type EditionPageParams = Promise<{ projectId: string; page: string }>;

/** The edition's page for a key, where it has one. */
export async function editionPage(page: string) {
  const pages = (await composition.ui?.())?.ProjectPages;
  return pages && Object.hasOwn(pages, page) ? pages[page] : undefined;
}

/** The page's title in the header; nothing for a key the edition has no page for. */
export async function EditionPageTitle({ params }: { params: EditionPageParams }) {
  const { page } = await params;
  return (await editionPage(page))?.title ?? null;
}

/** The sentence under the title, where the edition's page has one. */
export async function EditionPageDescription({ params }: { params: EditionPageParams }) {
  const { page } = await params;
  return (await editionPage(page))?.description ?? null;
}

/** The header's actions, where the edition's page has them. */
export async function EditionPageActions({ params }: { params: EditionPageParams }) {
  const { projectId, page } = await params;
  const Actions = (await editionPage(page))?.Actions;
  return Actions ? <Actions projectId={projectId} /> : null;
}

/** The edition's page body at its key; a 404 otherwise. */
export async function EditionProjectContent({ params }: { params: EditionPageParams }) {
  const { projectId, page } = await params;
  const entry = await editionPage(page);
  if (!entry) notFound();
  return <entry.Page projectId={projectId} />;
}

/**
 * The body's skeleton before the route reads the key: the edition's, so the project Overview's
 * skeleton never flashes first. Nothing without one. It reads no request data, so the App Shell
 * carries it.
 */
export async function EditionProjectSkeleton() {
  const Skeleton = (await composition.ui?.())?.ProjectPageSkeleton;
  return Skeleton ? <Skeleton /> : null;
}
