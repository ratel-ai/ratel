import { type ReactElement, type ReactNode, Suspense } from "react";

/**
 * What a page renders once its reads end: a page draws its skeleton at once and its content in
 * the Suspense around it (L5), so a test of the content renders that boundary's child.
 */
export async function pageContent(page: ReactNode): Promise<ReactElement> {
  const tree = page as ReactElement<{ children: ReactElement }>;
  if (tree.type !== Suspense) throw new Error("the page does not render its content in Suspense");
  const child = tree.props.children;
  const render = child.type as (props: unknown) => ReactElement | Promise<ReactElement>;
  return render(child.props);
}
