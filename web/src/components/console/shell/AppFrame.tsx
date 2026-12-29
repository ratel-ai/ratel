"use client";

import { Dialog } from "@base-ui/react/dialog";
import { IconButton } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { isTypingTarget } from "@ratel/design-system/peek";
import { Pending } from "@ratel/design-system/pending";
import { DIM_FOR_PAGE } from "@ratel/design-system/pending-reach";
import { TextPlaceholder } from "@ratel/design-system/states";
import { ToastProvider } from "@ratel/design-system/toast";
import { TooltipProvider } from "@ratel/design-system/tooltip";
import { Menu, Search } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import {
  type ReactNode,
  Suspense,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react";
import { AgentAsksProvider } from "@/components/console/agent/AgentAsks";
import { FloatingAgent } from "@/components/console/agent/FloatingAgent";
import { AgentPageProvider } from "@/components/console/agent/PageContext";
import { ConsoleToaster } from "@/components/console/agent/toast-dock";
import { consoleCommandActions } from "@/lib/console/command-actions";
import {
  type NavItem,
  projectIdFromPath,
  projectRoot,
  shortcutHref,
} from "@/lib/console/navigation";
import { shellEntries, shellRail, shellScope } from "@/lib/console/shell-view";
import { serializeSidebarCollapsedCookie } from "@/lib/console/sidebar-cookie";
import { type CommandAction, CommandMenu } from "./CommandMenu";
import { ConsoleLocationProvider, ConsoleSearchProvider } from "./console-location";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { SidebarContent } from "./Sidebar";
import type { ShellData, ShellSession, ShellStatics, ShellSwitches } from "./types";

/**
 * The console shell (DESIGN.md, Layout): rail on the left, the page on the right, no top bar.
 * Owns the global keyboard (⌘K, `[`, `?`, `g` then a letter), the mobile drawer and the
 * app-wide overlays (command menu, shortcuts, toasts).
 */
/**
 * A screen ported unchanged brings its own layout and wants the padding; a design system <Page>
 * (data-page) owns its edges and, as upstream's, fills the height in a flex column.
 */
export const MAIN_CLASS_NAME =
  "min-w-0 flex-1 px-6 py-8 outline-none lg:px-10 has-[>[data-page]]:flex has-[>[data-page]]:flex-col has-[>[data-page]]:p-0";

/** The mobile bar's title: the project, else the organization, else the edition's product name. */
export function mobileTitle(
  project: { name: string } | undefined,
  organizationName: string | null | undefined,
  productName: string,
): string {
  return project?.name ?? organizationName ?? productName;
}

/** How long `g` waits for its second key. */
const JUMP_WINDOW_MS = 1200;

export function AppFrame({
  data,
  statics,
  children,
}: {
  data: ShellData;
  statics: ShellStatics;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const jumpArmedAt = useRef(0);
  const [jumping, startJump] = useTransition();
  const [collapsed, setCollapsed] = useState(statics.initiallyCollapsed);
  // The drawer remembers the page it was opened on, so any navigation closes it without an effect.
  const [mobileOpenOn, setMobileOpenOn] = useState<string | null>(null);
  const mobileOpen = mobileOpenOn === pathname;
  const setMobileOpen = useCallback(
    (open: boolean) => setMobileOpenOn(open ? pathname : null),
    [pathname],
  );
  const [commandOpen, setCommandOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  // ⌘K, the shortcuts and the agent need the whole shell; until it lands they have no pages.
  const settled = useSettled(data);
  const shell = useMemo(() => {
    if (!settled) return null;
    const scope = shellScope(settled.session, pathname);
    const rail = shellRail(scope, settled.switches, statics, pathname);
    return { scope, rail, entries: shellEntries(scope, rail, pathname) };
  }, [settled, statics, pathname]);
  const items = shell?.rail.items ?? NO_ITEMS;
  const projectId = projectIdFromPath(pathname);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((current) => {
      const next = !current;
      // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is not in every supported browser
      document.cookie = serializeSidebarCollapsedCookie(next);
      // What the root layout read from the cookie: the shell's skeleton draws this width next time.
      if (next) document.documentElement.dataset.rail = "collapsed";
      else delete document.documentElement.dataset.rail;
      return next;
    });
  }, []);

  const actions = useMemo<CommandAction[]>(
    () =>
      consoleCommandActions({
        edition: statics.commandActions,
        collapsed,
        openShortcuts: () => setShortcutsOpen(true),
        toggleCollapsed,
      }),
    [statics.commandActions, collapsed, toggleCollapsed],
  );

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setCommandOpen((current) => !current);
        return;
      }
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        isTypingTarget(event.target)
      )
        return;
      // An open dialog or panel owns the keyboard.
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      if (event.key === "[") {
        event.preventDefault();
        toggleCollapsed();
        return;
      }
      if (event.key === "?") {
        event.preventDefault();
        setShortcutsOpen(true);
        return;
      }
      if (event.key === "g") {
        jumpArmedAt.current = Date.now();
        return;
      }
      if (jumpArmedAt.current && Date.now() - jumpArmedAt.current < JUMP_WINDOW_MS) {
        jumpArmedAt.current = 0;
        const href = shortcutHref(items, event.key);
        if (href) {
          event.preventDefault();
          startJump(() => router.push(href));
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [items, router, toggleCollapsed]);

  const sidebarProps = {
    data,
    statics,
    onSearch: () => setCommandOpen(true),
    onShortcuts: () => setShortcutsOpen(true),
  };

  const frame = (
    // The toasts' state around the frame: the floating agent counts them, to put them in its pile.
    <ToastProvider>
      <TooltipProvider>
        <div className="flex min-h-[calc(100dvh-var(--support-bar,0px))] bg-app text-fg">
          <Pending when={jumping} reach="page" />
          <aside
            aria-label="Sidebar"
            data-collapsed={collapsed || undefined}
            className={cn(
              "sticky top-[var(--support-bar,0px)] z-rail hidden h-[calc(100dvh-var(--support-bar,0px))] shrink-0 border-r border-line bg-rail transition-[width] duration-200 ease-enter motion-reduce:transition-none md:block",
              collapsed ? "w-12" : "w-60",
            )}
          >
            <SidebarContent
              {...sidebarProps}
              collapsed={collapsed}
              onToggleCollapsed={toggleCollapsed}
            />
          </aside>

          <div className="flex min-w-0 flex-1 flex-col">
            <div className="sticky top-[var(--support-bar,0px)] z-sticky flex h-12 items-center gap-2 border-b border-line bg-rail px-2 md:hidden">
              <IconButton label="Open menu" icon={<Menu />} onClick={() => setMobileOpen(true)} />
              <span className="min-w-0 flex-1 truncate text-ui font-semibold">
                <Suspense fallback={<TextPlaceholder className="w-32" />}>
                  <MobileTitle session={data.session} productName={statics.productName} />
                </Suspense>
              </span>
              <IconButton label="Search" icon={<Search />} onClick={() => setCommandOpen(true)} />
            </div>
            <main id="main-content" tabIndex={-1} className={cn(MAIN_CLASS_NAME, DIM_FOR_PAGE)}>
              <ConsoleSearchProvider>{children}</ConsoleSearchProvider>
            </main>
          </div>
        </div>

        <Dialog.Root open={mobileOpen} onOpenChange={setMobileOpen}>
          <Dialog.Portal>
            <Dialog.Backdrop className="fixed inset-0 z-dialog bg-scrim transition-opacity duration-160 data-starting-style:opacity-0 data-ending-style:opacity-0 md:hidden" />
            <Dialog.Popup className="fixed inset-y-0 left-0 z-dialog w-[min(18rem,85vw)] border-r border-line bg-rail outline-none transition-[translate] duration-200 ease-enter data-starting-style:-translate-x-full data-ending-style:-translate-x-full motion-reduce:transition-none md:hidden">
              <Dialog.Title className="sr-only">Navigation</Dialog.Title>
              <SidebarContent
                {...sidebarProps}
                collapsed={false}
                onNavigate={() => setMobileOpen(false)}
              />
            </Dialog.Popup>
          </Dialog.Portal>
        </Dialog.Root>

        <CommandMenu
          open={commandOpen}
          onOpenChange={setCommandOpen}
          entries={shell?.entries ?? NO_ENTRIES}
          actions={actions}
          projectsInSwitcher={Boolean(statics.scopeSwitcher)}
          organization={shell?.scope.organization}
        />
        <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} items={items} />
        {/* Mounted once for the project, so it keeps its state from page to page; the Agent page is
          the chat itself, so there it is out of view. */}
        {shell?.scope.project ? (
          <FloatingAgent away={onAgentPage(pathname, shell.scope.project.id)} />
        ) : null}
        {statics.overlays}
        {/* Docked on the floating agent where it shows (centred over it, at its width); elsewhere,
          in their corner as before. */}
        <ConsoleToaster
          docked={Boolean(shell?.scope.project && !onAgentPage(pathname, shell.scope.project.id))}
        />
      </TooltipProvider>
    </ToastProvider>
  );
  // The project agent's state, shared by the floating pill and the Overview's panel, and the page
  // in view that an interactive message carries. Mounted around every project page; it starts
  // once the shell knows the project.
  // The address's project, for the page headers' crumbs (`console-location.tsx`); its query is
  // read around the page alone (`ConsoleSearchProvider`), so a change of query leaves the shell be.
  return (
    <ConsoleLocationProvider pathname={pathname} projectId={projectId}>
      {projectId ? (
        <AgentPageProvider projectId={projectId}>
          <AgentAsksProvider
            projectId={projectId}
            userId={settled?.session.account?.id ?? null}
            authorId={settled?.session.account?.externalId ?? null}
            organization={shell?.scope.organization}
            enabled={Boolean(shell?.scope.project)}
          >
            {frame}
          </AgentAsksProvider>
        </AgentPageProvider>
      ) : (
        frame
      )}
    </ConsoleLocationProvider>
  );
}

const NO_ITEMS: NavItem[] = [];
const NO_ENTRIES: ReturnType<typeof shellEntries> = [];

/** The mobile bar's title, once the session names the project or the organization. */
function MobileTitle({
  session,
  productName,
}: {
  session: ShellData["session"];
  productName: string;
}) {
  const pathname = usePathname();
  const scope = shellScope(use(session), pathname);
  return mobileTitle(scope.project, scope.organizationName, productName);
}

/** Both reads, once they are in; null before. For what never draws on the server. */
function useSettled(data: ShellData): { session: ShellSession; switches: ShellSwitches } | null {
  // A refresh hands new promises: the last pair stays until they land, so the agent, ⌘K and the
  // shortcuts never drop out (and the agent's state is never lost) in between.
  const [settled, setSettled] = useState<{ session: ShellSession; switches: ShellSwitches } | null>(
    null,
  );
  useEffect(() => {
    let live = true;
    Promise.all([data.session, data.switches]).then(
      ([session, switches]) => {
        if (live) setSettled({ session, switches });
      },
      // A failed read shows in the rail's own boundary.
      () => {},
    );
    return () => {
      live = false;
    };
  }, [data]);
  return settled;
}

/** The Agent page and its sections have the chat itself: no floating agent there. */
function onAgentPage(pathname: string, projectId: string): boolean {
  const base = `${projectRoot(projectId)}/agent`;
  return pathname === base || pathname.startsWith(`${base}/`);
}
