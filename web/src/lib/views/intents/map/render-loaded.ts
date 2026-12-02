import { createRequire } from "node:module";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/** The same CommonJS instance `next/dynamic` registers its loaders with. */
const Loadable: { preloadAll: () => Promise<void> } = createRequire(import.meta.url)(
  "next/dist/shared/lib/loadable.shared-runtime",
).default;

/**
 * Test support: the markup of `element` once every part it loads on demand has loaded. Outside
 * Next's bundler `next/dynamic` is its loadable form, which draws a part's placeholder on the
 * server until `preloadAll` has run the part's loader.
 */
export async function renderLoaded(element: ReactElement): Promise<string> {
  await Loadable.preloadAll();
  return renderToStaticMarkup(element);
}
