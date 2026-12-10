"use client";

import { Dialog } from "@base-ui/react/dialog";
import { IconButton } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { isTypingTarget } from "@ratel/design-system/peek";
import { Toaster } from "@ratel/design-system/toast";
import { TooltipProvider } from "@ratel/design-system/tooltip";
import { Menu, Search } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AgentAsksProvider } from "@/components/console/agent/AgentAsks";
import { FloatingAgent } from "@/components/console/agent/FloatingAgent";
import { AgentPageProvider } from "@/components/console/agent/PageContext";
import { consoleCommandActions } from "@/lib/console/command-actions";
import {
  activeNavItemId,
  commandEntries,
  consoleNav,
  findProject,
  projectIdFromPath,
  projectRoot,
  shellOrganization,
  shortcutHref,
  visibleOrganizationNav,
} from "@/lib/console/navigation";
import { serializeSidebarCollapsedCookie } from "@/lib/console/sidebar-cookie";
import { type CommandAction, CommandMenu } from "./CommandMenu";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { SidebarContent } from "./Sidebar";
import type { ShellData } from "./types";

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

export function AppFrame({ data, children }: { data: ShellData; children: ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const jumpArmedAt = useRef(0);
  const [collapsed, setCollapsed] = useState(data.initiallyCollapsed);
  // The drawer remembers the page it was opened on, so any navigation closes it without an effect.
  const [mobileOpenOn, setMobileOpenOn] = useState<string | null>(null);
  const mobileOpen = mobileOpenOn === pathname;
  const setMobileOpen = useCallback(
    (open: boolean) => setMobileOpenOn(open ? pathname : null),
    [pathname],
  );
  const [commandOpen, setCommandOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const project = findProject(data.projects, projectIdFromPath(pathname));
  // Upstream's choice: the project's organization, else the route's, else the active one.
  const organization = shellOrganization(
    data.organizations,
    data.projects,
    pathname,
    data.organizationSlug,
  );
  const organizationSlug = organization?.slug ?? data.organizationSlug;
  const organizationName = organization?.name ?? data.organizationName;
  const organizationProjects = useMemo(
    () =>
      organization
        ? data.projects.filter((candidate) => candidate.organizationId === organization.id)
        : data.projects,
    [organization, data.projects],
  );
  const organizationNav = useMemo(
    () =>
      visibleOrganizationNav(
        data.organizationNav,
        (organizationSlug && data.hiddenOrganizationNav[organizationSlug]) || [],
      ),
    [data.organizationNav, data.hiddenOrganizationNav, organizationSlug],
  );
  const entityPages = Boolean(
    organization && data.entityPagesOrganizations?.includes(organization.id),
  );
  const sentiment = Boolean(organization && data.sentimentOrganizations?.includes(organization.id));
  const hallucinations = Boolean(
    organization && data.hallucinationOrganizations?.includes(organization.id),
  );
  const sandboxPage = Boolean(organization && data.sandboxOrganizations?.includes(organization.id));
  const evalsPage = Boolean(organization && data.evalsOrganizations?.includes(organization.id));
  const agentPage = Boolean(organization && data.agentOrganizations?.includes(organization.id));
  const agentConfigPages = Boolean(
    organization && data.agentConfigOrganizations?.includes(organization.id),
  );
  const items = useMemo(
    () =>
      consoleNav({
        projectId: project?.id,
        organizationSlug: organizationSlug ?? undefined,
        additions: data.editionNav,
        organizationAdditions: organizationNav,
        projectGroups: data.projectNav,
        entityPages,
        sentiment,
        hallucinations,
        sandboxPage,
        evalsPage,
        agentPage,
        agentConfigPages,
      }),
    [
      project,
      organizationSlug,
      data.editionNav,
      organizationNav,
      data.projectNav,
      entityPages,
      sentiment,
      hallucinations,
      sandboxPage,
      evalsPage,
      agentPage,
      agentConfigPages,
    ],
  );
  const activeId = activeNavItemId(pathname, items);
  // Inside a project ⌘K reaches the organization's pages too.
  const organizationItems = useMemo(
    () =>
      project
        ? consoleNav({
            projectId: undefined,
            organizationSlug: organizationSlug ?? undefined,
            additions: data.editionNav,
            organizationAdditions: organizationNav,
          })
        : [],
    [project, organizationSlug, data.editionNav, organizationNav],
  );
  const entries = useMemo(
    () =>
      commandEntries({
        items,
        organizationItems,
        projectId: project?.id,
        projects: organizationProjects,
        pathname,
        organizationSlug: organizationSlug ?? undefined,
      }),
    [items, organizationItems, project, organizationProjects, pathname, organizationSlug],
  );

  const toggleCollapsed = useCallback(() => {
    setCollapsed((current) => {
      const next = !current;
      // biome-ignore lint/suspicious/noDocumentCookie: the Cookie Store API is not in every supported browser
      document.cookie = serializeSidebarCollapsedCookie(next);
      return next;
    });
  }, []);

  const actions = useMemo<CommandAction[]>(
    () =>
      consoleCommandActions({
        edition: data.commandActions,
        collapsed,
        openShortcuts: () => setShortcutsOpen(true),
        toggleCollapsed,
      }),
    [data.commandActions, collapsed, toggleCollapsed],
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
          router.push(href);
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [items, router, toggleCollapsed]);

  const sidebarProps = {
    items,
    activeId,
    organizationName,
    organizationSlug,
    projects: organizationProjects,
    project,
    account: data.account,
    accountMenuItems: data.accountMenuItems,
    accountMenuEndItems: data.accountMenuEndItems,
    theme: data.theme,
    scopeSwitcher: data.scopeSwitcher,
    onSearch: () => setCommandOpen(true),
    onShortcuts: () => setShortcutsOpen(true),
  };

  const frame = (
    <TooltipProvider>
      <div className="flex min-h-[calc(100dvh-var(--support-bar,0px))] bg-app text-fg">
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
              {mobileTitle(project, organizationName, data.productName)}
            </span>
            <IconButton label="Search" icon={<Search />} onClick={() => setCommandOpen(true)} />
          </div>
          <main id="main-content" tabIndex={-1} className={MAIN_CLASS_NAME}>
            {children}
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
        entries={entries}
        actions={actions}
        projectsInSwitcher={Boolean(data.scopeSwitcher)}
      />
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} items={items} />
      {/* Mounted once for the project, so it keeps its state from page to page; the Agent page is
          the chat itself, so there it is out of view. */}
      {project && agentPage ? <FloatingAgent away={onAgentPage(pathname, project.id)} /> : null}
      {data.overlays}
      <Toaster />
    </TooltipProvider>
  );
  // The project agent's state, shared by the floating pill and the Overview's panel, and the page
  // in view that an interactive message carries.
  return project && agentPage ? (
    <AgentPageProvider projectId={project.id}>
      <AgentAsksProvider
        // Another project: its own cards, work and link, from the start.
        key={project.id}
        projectId={project.id}
        userId={data.account?.id ?? null}
        cardVersions={Boolean(
          organization && data.overviewSetupOrganizations?.includes(organization.id),
        )}
      >
        {frame}
      </AgentAsksProvider>
    </AgentPageProvider>
  ) : (
    frame
  );
}

/** The Agent page and its sections have the chat itself: no floating agent there. */
function onAgentPage(pathname: string, projectId: string): boolean {
  const base = `${projectRoot(projectId)}/agent`;
  return pathname === base || pathname.startsWith(`${base}/`);
}
