"use client";

import { Button } from "@ratel/design-system/button";
import { MessageSquareText, X } from "lucide-react";
import { useRouter } from "next/navigation";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  finishPageCommandAction,
  takePageCommandsAction,
} from "@/app/(console)/project/[projectId]/agent/actions";
import type { PageCommandView } from "@/lib/agents/page/actions";
import {
  type PageActionDeclaration,
  type PageContext,
  type PageView,
  pageIdentity,
  projectPagePath,
} from "@/lib/agents/page/context";
import { pagePollDelay } from "@/lib/agents/page/poll";
import { backgroundRead } from "@/lib/console/background-read";
import type { HintSubject } from "@/lib/views/agent-widget/hint-prompts";
import type { HintKind } from "@/lib/views/agent-widget/notes";

/**
 * The page in view, for the agent. The project frame
 * gives every page its identity from the address; a page that knows more (Explore, a dashboard)
 * registers its view and its actions with `useAgentPageView`. The elements the agent may focus or
 * pin a comment on carry `data-agent-anchor`. `useAgentPageContext` reads the context at the
 * moment of a send, so the message carries what the member saw then.
 *
 * `usePageCommandRunner` runs the agent's UI commands of an interactive thread on this page: go
 * to a page of the project, focus an element, pin a comment (shown until the member dismisses
 * it), or run a declared action. It runs nothing else.
 */

/** One action a page offers the agent: its declaration, and what it does here. */
export type PageAction = Omit<PageActionDeclaration, "id"> & {
  /** Absent for an action that saves through its MCP operation (`operationId`). */
  run?: (params: Record<string, unknown>) => string | undefined | Promise<string | undefined>;
};

/** A page's view and actions, with the path it registered on. */
type Entry = { path: string; view: PageView; actions: Record<string, PageAction> };
type Pin = { id: string; anchor: string; text: string };

type Registry = {
  register(entry: Omit<Entry, "path">): () => void;
  /** Whether the page at this path registered its view. */
  registered(path: string): boolean;
  context(): PageContext | null;
  action(id: string): PageAction | undefined;
  pin(anchor: string, text: string): void;
  /** A page's moment for a hint of the floating agent; the listeners hear it with its path. */
  offerHint(kind: HintKind, subject?: HintSubject): void;
  onHint(listener: HintListener): () => void;
};
/** A hint offered: its kind, what the page knows of its subject, and the path it was offered on. */
export type HintOffer = { kind: HintKind; subject?: HintSubject; path: string };
type HintListener = (offer: HintOffer) => void;

const PageRegistryContext = createContext<Registry | null>(null);
const ANCHOR_ATTR = "data-agent-anchor";
const MAX_ANCHORS = 60;
const FOCUS_MS = 2_500;
/** Time for a page action's change to render before the page's context is read. */
const SETTLE_MS = 900;
/** The longest wait for a new page to show and register its view. */
const NAVIGATION_MS = 8_000;

export function AgentPageProvider({
  projectId,
  children,
}: {
  projectId: string;
  children: ReactNode;
}) {
  // The entries by registration; the latest one is the page's.
  const entries = useRef(new Map<number, Entry>());
  const next = useRef(0);
  const [pins, setPins] = useState<Pin[]>([]);
  const hintListeners = useRef(new Set<HintListener>());
  // The latest offer, for a listener that comes after it on the same page (the agent mounts late).
  const lastHint = useRef<HintOffer | null>(null);
  const registry = useMemo<Registry>(() => {
    // The latest view of the page in the address: a page that is gone may unmount late.
    const latest = () =>
      [...entries.current.values()].findLast((entry) => entry.path === window.location.pathname);
    return {
      register(entry) {
        const key = next.current++;
        entries.current.set(key, { ...entry, path: window.location.pathname });
        return () => {
          entries.current.delete(key);
        };
      },
      context() {
        const page = pageIdentity(window.location.pathname, projectId);
        if (!page) return null;
        const entry = latest();
        const actions = Object.entries(entry?.actions ?? {}).map(
          ([id, { run: _run, ...rest }]) => ({
            id,
            ...rest,
          }),
        );
        return {
          projectId,
          page,
          ...(entry?.view ?? {}),
          anchors: pageAnchors(),
          ...(actions.length > 0 ? { actions } : {}),
        };
      },
      registered: (path) => [...entries.current.values()].some((entry) => entry.path === path),
      action: (id) => latest()?.actions[id],
      pin(anchor, text) {
        setPins((current) => [...current, { id: `${Date.now()}-${current.length}`, anchor, text }]);
      },
      offerHint(kind, subject) {
        const offer = { kind, ...(subject ? { subject } : {}), path: window.location.pathname };
        lastHint.current = offer;
        for (const listener of hintListeners.current) listener(offer);
      },
      onHint(listener) {
        hintListeners.current.add(listener);
        const last = lastHint.current;
        if (last && last.path === window.location.pathname) listener(last);
        return () => {
          hintListeners.current.delete(listener);
        };
      },
    };
  }, [projectId]);
  return (
    <PageRegistryContext.Provider value={registry}>
      {children}
      <PinnedComments
        pins={pins}
        onDismiss={(id) => setPins((current) => current.filter((pin) => pin.id !== id))}
      />
    </PageRegistryContext.Provider>
  );
}

/** A page tells the agent what is in view and what it may do; null for its identity alone. */
export function useAgentPageView(
  view: PageView | null,
  actions: Record<string, PageAction> = {},
): void {
  const registry = useContext(PageRegistryContext);
  // The handlers change each render: the registration reads the latest through a ref.
  const latest = useRef(actions);
  latest.current = actions;
  const key = view ? JSON.stringify([view, Object.keys(actions)]) : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `view` and the action ids.
  useEffect(() => {
    if (!registry || !view) return;
    const proxied = Object.fromEntries(
      Object.entries(latest.current).map(([id, action]) => [
        id,
        {
          ...action,
          ...(action.run
            ? { run: (params: Record<string, unknown>) => latest.current[id]?.run?.(params) }
            : {}),
        },
      ]),
    );
    return registry.register({ view, actions: proxied });
  }, [registry, key]);
}

/**
 * A page offers a hint of the floating agent when its moment comes (Explore: the second run of a
 * changed query). The floating agent decides whether it shows (`hintAllowed`).
 */
export function useAgentHintOffer(): (kind: HintKind, subject?: HintSubject) => void {
  const registry = useContext(PageRegistryContext);
  return useCallback(
    (kind: HintKind, subject?: HintSubject) => registry?.offerHint(kind, subject),
    [registry],
  );
}

/**
 * A page whose state on open calls for a hint (a failed trace): `kind`, or null for none, with
 * what the page knows of its subject for the hint's prompt (`hintPrompt`).
 */
export function useAgentHintOnOpen(kind: HintKind | null, subject?: HintSubject): void {
  const offer = useAgentHintOffer();
  const latest = useRef(subject);
  latest.current = subject;
  // The subject is a new object at each render: its text stands for it.
  const key = JSON.stringify(subject ?? null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for `subject`.
  useEffect(() => {
    if (kind) offer(kind, latest.current);
  }, [kind, key, offer]);
}

/** The floating agent hears the pages' hints, with the path each was offered on. */
export function useAgentHintOffers(listener: HintListener): void {
  const registry = useContext(PageRegistryContext);
  const latest = useRef(listener);
  latest.current = listener;
  useEffect(() => registry?.onHint((offer) => latest.current(offer)), [registry]);
}

/** Read the page context now, for a message: null outside a project page. */
export function useAgentPageContext(): () => PageContext | null {
  const registry = useContext(PageRegistryContext);
  return useCallback(() => registry?.context() ?? null, [registry]);
}

/**
 * Run the agent's UI commands of an interactive thread on this page while `active`, and write
 * each one's result with the page after it. The page asks for commands fast at first and slower
 * while none comes (`pagePollDelay`), and not at all while the tab is hidden: a hidden page
 * cannot show what a command does. It asks again at once when the tab shows.
 */
export function usePageCommandRunner(
  projectId: string,
  threadId: string | null,
  active: boolean,
): void {
  const registry = useContext(PageRegistryContext);
  const router = useRouter();
  useEffect(() => {
    if (!registry || !threadId || !active) return;
    let stopped = false;
    let busy = false;
    let idle = 0;
    let timer: number | undefined;
    const plan = () => {
      window.clearTimeout(timer);
      if (!stopped) timer = window.setTimeout(tick, pagePollDelay(idle));
    };
    async function tick() {
      if (busy || stopped || !threadId || !registry) return;
      // A hidden tab waits: `onVisible` starts it again.
      if (document.visibilityState !== "visible") return;
      busy = true;
      try {
        await backgroundRead(async () => {
          const taken = await takePageCommandsAction({ projectId, threadId });
          idle = taken.ok && taken.commands.length > 0 ? 0 : idle + 1;
          for (const command of taken.ok ? taken.commands : []) {
            const outcome = await runCommand(command, registry, (path) => router.push(path));
            await finishPageCommandAction({
              projectId,
              threadId,
              commandId: command.id,
              ...outcome,
              page: registry.context(),
            });
          }
        });
      } finally {
        busy = false;
        plan();
      }
    }
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      idle = 0;
      void tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    void tick();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [registry, router, projectId, threadId, active]);
}

/** One command on this page: done with a note, or failed with the reason. */
async function runCommand(
  command: PageCommandView,
  registry: Registry,
  navigate: (path: string) => void,
): Promise<{ ok: true; note?: string } | { ok: false; error: string }> {
  try {
    switch (command.kind) {
      case "read_page":
        return { ok: true };
      case "go_to_page": {
        // The same check as the server's, again: only a path that resolves inside the project.
        const projectId = registry.context()?.projectId ?? "";
        const path = projectPagePath(command.target ?? "", projectId);
        if (!path) return { ok: false, error: "That page is outside this project." };
        const pathname = path.split(/[?#]/)[0] ?? "";
        navigate(path);
        await pageShown(pathname, registry);
        return { ok: true, note: `Opened ${path}.` };
      }
      case "focus_element": {
        const element = anchorElement(command.target);
        if (!element) return { ok: false, error: `No element ${command.target} on the page.` };
        focusElement(element);
        return { ok: true, note: `Focused ${command.target}.` };
      }
      case "pin_comment": {
        const element = anchorElement(command.target);
        const text = typeof command.params.text === "string" ? command.params.text : "";
        if (!element || !command.target) {
          return { ok: false, error: `No element ${command.target} on the page.` };
        }
        element.scrollIntoView({ behavior: "smooth", block: "center" });
        registry.pin(command.target, text);
        return { ok: true, note: `Pinned a comment on ${command.target}.` };
      }
      case "run_page_action": {
        const action = command.target ? registry.action(command.target) : undefined;
        if (!action?.run) {
          return { ok: false, error: `The page has no action ${command.target} to run here.` };
        }
        const note = await action.run(command.params);
        await settle();
        return { ok: true, note: note ?? `Ran ${command.target}.` };
      }
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "The page failed." };
  }
}

/** The comments the agent pinned, each beside its element, until the member dismisses it. */
function PinnedComments({ pins, onDismiss }: { pins: Pin[]; onDismiss(id: string): void }) {
  const [, redraw] = useState(0);
  useEffect(() => {
    if (pins.length === 0) return;
    const again = () => redraw((count) => count + 1);
    window.addEventListener("scroll", again, true);
    window.addEventListener("resize", again);
    const timer = setInterval(again, 500);
    return () => {
      window.removeEventListener("scroll", again, true);
      window.removeEventListener("resize", again);
      clearInterval(timer);
    };
  }, [pins.length]);
  if (pins.length === 0) return null;
  return createPortal(
    pins.map((pin) => {
      const box = anchorElement(pin.anchor)?.getBoundingClientRect();
      if (!box) return null;
      return (
        <aside
          key={pin.id}
          data-agent-pin={pin.anchor}
          aria-label="The agent's comment"
          className="surface-glass fixed z-panel flex max-w-xs items-start gap-2 rounded-lg p-2 text-xs text-fg shadow-lg"
          style={{ top: Math.max(8, box.top + 8), left: Math.max(8, box.right - 300) }}
        >
          <MessageSquareText aria-hidden className="mt-0.5 size-3.5 shrink-0 text-accent-mark" />
          <p className="min-w-0 flex-1">{pin.text}</p>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="Dismiss the comment"
            onClick={() => onDismiss(pin.id)}
          >
            <X aria-hidden className="size-3" />
          </Button>
        </aside>
      );
    }),
    document.body,
  );
}

function pageAnchors(): string[] {
  const anchors = [...document.querySelectorAll<HTMLElement>(`[${ANCHOR_ATTR}]`)].flatMap(
    (element) => element.getAttribute(ANCHOR_ATTR) ?? [],
  );
  return [...new Set(anchors)].slice(0, MAX_ANCHORS);
}

function anchorElement(anchor: string | null): HTMLElement | null {
  if (!anchor) return null;
  return document.querySelector<HTMLElement>(`[${ANCHOR_ATTR}="${CSS.escape(anchor)}"]`);
}

/** Scroll to the element and outline it for a moment. */
function focusElement(element: HTMLElement): void {
  element.scrollIntoView({ behavior: "smooth", block: "center" });
  const before = { outline: element.style.outline, offset: element.style.outlineOffset };
  element.style.outline = "2px solid var(--color-focus)";
  element.style.outlineOffset = "4px";
  element.setAttribute("data-agent-focused", "");
  window.setTimeout(() => {
    element.style.outline = before.outline;
    element.style.outlineOffset = before.offset;
    element.removeAttribute("data-agent-focused");
  }, FOCUS_MS);
}

/**
 * Wait until the address shows the new page and the page registered its view; a page with no
 * view of its own gets a moment to render.
 */
async function pageShown(pathname: string, registry: Registry): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < NAVIGATION_MS) {
    if (window.location.pathname === pathname && registry.registered(pathname)) return;
    await new Promise((resolve) => window.setTimeout(resolve, 100));
  }
}

function settle(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, SETTLE_MS));
}
