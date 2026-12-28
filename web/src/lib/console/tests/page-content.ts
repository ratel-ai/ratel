import { type ReactElement, type ReactNode, Suspense } from "react";

/** The first Suspense in a page's tree, through its elements' children: the body's boundary. */
function bodyBoundary(node: ReactNode): ReactElement<{ children: ReactNode }> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = bodyBoundary(child);
      if (found) return found;
    }
    return null;
  }
  if (!node || typeof node !== "object" || !("type" in node)) return null;
  const element = node as ReactElement<{ children?: ReactNode }>;
  if (element.type === Suspense) return element as ReactElement<{ children: ReactNode }>;
  return bodyBoundary(element.props.children);
}

/**
 * What a page renders once its reads end: a page draws its header at once and its content in a
 * Suspense (L5), so a test of the content renders that boundary's child. The child may be the
 * page's `params.then(…)`, a promise of the element.
 */
export async function pageContent(page: ReactNode): Promise<ReactElement> {
  const boundary = bodyBoundary(page);
  if (!boundary) throw new Error("the page does not render its content in Suspense");
  const child = (await boundary.props.children) as ReactElement;
  const render = child.type as (props: unknown) => ReactElement | Promise<ReactElement>;
  return render(child.props);
}
