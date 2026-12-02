"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";
import { type PageContext, type PageView, pageIdentity } from "@/lib/agents/page/context";

/**
 * The page in view, for the agent (plan decision page-context-and-ui-tools). The project frame
 * gives every page its identity from the address; a page that knows more (Explore, a dashboard)
 * registers its view with `useAgentPageView`. `useAgentPageContext` reads the context at the
 * moment of a send, so the message carries what the member saw then.
 */

type Registry = {
  register(view: PageView): () => void;
  context(): PageContext | null;
};

const PageRegistryContext = createContext<Registry | null>(null);

export function AgentPageProvider({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  // The views by registration; the latest one is the page's.
  const views = useRef(new Map<number, PageView>());
  const next = useRef(0);
  const registry = useMemo<Registry>(
    () => ({
      register(view) {
        const key = next.current++;
        views.current.set(key, view);
        return () => {
          views.current.delete(key);
        };
      },
      context() {
        const page = pageIdentity(window.location.pathname, projectId);
        if (!page) return null;
        const view = [...views.current.values()].at(-1);
        return { projectId, page, ...(view ?? {}) };
      },
    }),
    [projectId],
  );
  return <PageRegistryContext.Provider value={registry}>{children}</PageRegistryContext.Provider>;
}

/** A page tells the agent what is in view; null for nothing more than its identity. */
export function useAgentPageView(view: PageView | null): void {
  const registry = useContext(PageRegistryContext);
  // The view changes with each render's objects: re-register only when its content changed.
  const key = view ? JSON.stringify(view) : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `view`.
  useEffect(() => {
    if (!registry || !view) return;
    return registry.register(view);
  }, [registry, key]);
}

/** Read the page context now, for a message: null outside a project page. */
export function useAgentPageContext(): () => PageContext | null {
  const registry = useContext(PageRegistryContext);
  return useCallback(() => registry?.context() ?? null, [registry]);
}
