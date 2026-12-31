import Module from "node:module";
import { setImmediate } from "node:timers/promises";
import {
  AppRouterContext,
  type AppRouterInstance,
} from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

/**
 * Render helpers for the task page tests: the router contexts the client
 * parts read, and the checks every task page passes (DESIGN.md's copy and
 * type rules, the product's nouns, and no request text in an attribute).
 */

// Stylesheet imports of the ds runtime load as nothing under node.
(
  Module as unknown as { _extensions: Record<string, (module: { exports: unknown }) => void> }
)._extensions[".css"] = (module) => {
  module.exports = {};
};

/** `registerHooks` of Node 24: the types of this package are older. */
type Load = (
  url: string,
  context: unknown,
  next: (url: string, context: unknown) => unknown,
) => unknown;
const { registerHooks } = Module as unknown as {
  registerHooks(hooks: { load: Load }): { deregister(): void };
};

const ROUTER = {
  back() {},
  forward() {},
  prefetch() {},
  push() {},
  replace() {},
  refresh() {},
  hmrRefresh() {},
} as unknown as AppRouterInstance;

export const PROJECT_ID = "11111111-1111-4111-8111-111111111111";

export function render(
  node: ReactElement,
  { pathname = `/project/${PROJECT_ID}/health/tasks`, search = "" } = {},
): string {
  return renderToStaticMarkup(
    createElement(
      AppRouterContext.Provider,
      { value: ROUTER },
      createElement(
        PathnameContext.Provider,
        { value: pathname },
        createElement(SearchParamsContext.Provider, { value: new URLSearchParams(search) }, node),
      ),
    ),
  );
}

/**
 * The markup with the parts that load as a chunk of their own. Outside the app, `next/dynamic` starts
 * a chunk at the first render and draws it at the next one. `chunks` imports the same modules, so it
 * says when they are here.
 */
export async function renderWithChunks(
  node: ReactElement,
  chunks: () => Promise<unknown>,
): Promise<string> {
  // A chunk is an ES module: the rule above for stylesheets does not reach it.
  const stylesheets = registerHooks({
    load: (url, context, next) =>
      url.endsWith(".css")
        ? { format: "module", source: "", shortCircuit: true }
        : next(url, context),
  });
  try {
    render(node);
    await chunks();
    await setImmediate();
    return render(node);
  } finally {
    stylesheets.deregister();
  }
}

/** The words a reader sees: markup stripped. */
export function visibleText(html: string): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

/** Every attribute value in the markup. */
export function attributeValues(html: string): string[] {
  return [...html.matchAll(/\s[\w:-]+="([^"]*)"/g)].map((match) => match[1]!);
}
