"use client";

import { IconButton } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { LinkPending } from "@ratel/design-system/link-pending";
import {
  SELECTION_BRANCH,
  selectionLink,
  selectionMark,
} from "@ratel/design-system/link-selection";
import { Menu, MenuContent, MenuGroup, MenuLinkItem, MenuTrigger } from "@ratel/design-system/menu";
import { DIM_FOR_SCOPE } from "@ratel/design-system/pending-reach";
import { Tooltip } from "@ratel/design-system/tooltip";
import { ChevronRight, PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Suspense, use, useContext, useMemo, useState } from "react";
import {
  activeNavItemId,
  type NavItem,
  projectIdFromPath,
  railParts,
} from "@/lib/console/navigation";
import { railShape, shellRail, shellScope } from "@/lib/console/shell-view";
import { carriedHref } from "@/lib/views/sources/param";
import { AccountMenu } from "./AccountMenu";
import { AnalysisFreshness } from "./AnalysisFreshness";
import { iconMotionHandlers } from "./icon-motion";
import { NAV_ICONS } from "./nav-icons";
import { ProjectSwitcher } from "./ProjectSwitcher";
import {
  FOOT_CLASS_NAME,
  FootPlaceholder,
  RailPlaceholder,
  railClassName,
  railSections,
  SEARCH_BOX_CLASS_NAME,
  SearchBoxContent,
  SidebarLayout,
  SwitcherPlaceholder,
} from "./SidebarParts";
import type { ShellData, ShellNav, ShellSession, ShellStatics } from "./types";

export type SidebarProps = {
  /** The shell's reads, still streaming: each part of the rail waits for its own. */
  data: ShellData;
  statics: Pick<
    ShellStatics,
    | "editionNav"
    | "organizationNav"
    | "projectNav"
    | "scopeSwitcher"
    | "accountMenuItems"
    | "accountMenuEndItems"
  >;
  collapsed: boolean;
  /** Absent in the mobile drawer, which is always expanded. */
  onToggleCollapsed?: () => void;
  onSearch: () => void;
  onShortcuts: () => void;
  /** Called when a link is followed, so the mobile drawer can close. */
  onNavigate?: () => void;
};

/**
 * The left of the inverted L (DESIGN.md, Layout): where you are, search, the rail, and you. The
 * rail's `footer` items (MCP) are pinned at its foot, above the analysis line and the account. Dimmer than the page; the selection mark is the only color on it.
 *
 * It draws at once: its edges, search and the collapse button need no read. The switcher waits
 * for the session, the links and the foot for the organization's switches, each behind its own
 * Suspense whose placeholder has its size and place (`SidebarParts`).
 *
 * The selection moves on click: a rail link whose page is loading takes the current look at once
 * (surface, text, its icon or dot) and the current link lets go of it, across the list and the
 * footer (`@ratel/design-system/link-selection`). aria-current stays on the page actually shown
 * until the new one lands.
 */
export function SidebarContent({
  data,
  statics,
  collapsed,
  onToggleCollapsed,
  onSearch,
  onShortcuts,
  onNavigate,
}: SidebarProps) {
  const pathname = usePathname();
  const shape = useMemo(() => railShape(statics, pathname), [statics, pathname]);
  const shapeActive = activeNavItemId(pathname, [...shape.list, ...shape.footer]);
  return (
    <SidebarLayout
      collapsed={collapsed}
      head={
        <>
          <Suspense fallback={<SwitcherPlaceholder collapsed={collapsed} />}>
            {statics.scopeSwitcher ? (
              collapsed ? (
                statics.scopeSwitcher.collapsed
              ) : (
                statics.scopeSwitcher.expanded
              )
            ) : (
              <CoreSwitcher session={data.session} collapsed={collapsed} />
            )}
          </Suspense>
          {onToggleCollapsed && !collapsed ? (
            <IconButton
              label="Collapse sidebar"
              shortcut="["
              size="icon-sm"
              icon={<PanelLeftClose />}
              onClick={onToggleCollapsed}
            />
          ) : null}
        </>
      }
      tools={
        <>
          {onToggleCollapsed && collapsed ? (
            <IconButton
              label="Expand sidebar"
              shortcut="["
              size="icon-sm"
              icon={<PanelLeftOpen />}
              onClick={onToggleCollapsed}
            />
          ) : null}
          <SearchButton collapsed={collapsed} onSearch={onSearch} />
        </>
      }
      rail={
        <Suspense
          fallback={
            <RailPlaceholder list={shape.list} activeId={shapeActive} collapsed={collapsed} />
          }
        >
          <Rail data={data} statics={statics} collapsed={collapsed} onNavigate={onNavigate} />
        </Suspense>
      }
      foot={
        <Suspense
          fallback={
            <FootPlaceholder
              footer={shape.footer}
              activeId={shapeActive}
              inProject={projectIdFromPath(pathname) !== undefined}
              collapsed={collapsed}
            />
          }
        >
          <Foot
            data={data}
            statics={statics}
            collapsed={collapsed}
            onShortcuts={onShortcuts}
            onNavigate={onNavigate}
          />
        </Suspense>
      }
    />
  );
}

/** Search opens ⌘K; it needs nothing read. */
export function SearchButton({
  collapsed,
  onSearch,
}: {
  collapsed: boolean;
  onSearch: () => void;
}) {
  return collapsed ? (
    <IconButton
      label="Search"
      shortcut="⌘K"
      size="icon-sm"
      icon={<Search />}
      onClick={onSearch}
      data-tour="command-palette"
    />
  ) : (
    <button
      type="button"
      data-tour="command-palette"
      onClick={onSearch}
      className={SEARCH_BOX_CLASS_NAME}
    >
      <SearchBoxContent />
    </button>
  );
}

/** The scope and rail the path shows, once both reads are in. */
function useShellRail(data: ShellData, nav: ShellNav) {
  const pathname = usePathname();
  const session = use(data.session);
  const switches = use(data.switches);
  return useMemo(() => {
    const scope = shellScope(session, pathname);
    return { session, scope, rail: shellRail(scope, switches, nav, pathname) };
  }, [session, switches, nav, pathname]);
}

/** The project switcher, once the session names the organization and its projects. */
function CoreSwitcher({
  session,
  collapsed,
}: {
  session: Promise<ShellSession>;
  collapsed: boolean;
}) {
  const pathname = usePathname();
  const scope = shellScope(use(session), pathname);
  return (
    <ProjectSwitcher
      organizationName={scope.organizationName}
      organizationSlug={scope.organizationSlug}
      projects={scope.projects}
      project={scope.project}
      collapsed={collapsed}
    />
  );
}

function Rail({
  data,
  statics,
  collapsed,
  onNavigate,
}: {
  data: ShellData;
  statics: ShellNav;
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  const { scope, rail } = useShellRail(data, statics);
  return (
    <RailView
      items={railParts(rail.items).list}
      activeId={rail.activeId}
      inProject={Boolean(scope.project)}
      collapsed={collapsed}
      onNavigate={onNavigate}
    />
  );
}

/** The links, by section. */
export function RailView({
  items,
  activeId,
  inProject,
  collapsed,
  onNavigate,
}: {
  items: readonly NavItem[];
  activeId: string | null;
  inProject: boolean;
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  return (
    <nav
      aria-label={railLandmark(inProject)}
      className={cn(railClassName(collapsed), DIM_FOR_SCOPE)}
    >
      {railSections(items).map(({ id, items: sectionItems }) => (
        <div key={id} className={cn("flex flex-col gap-0.5", collapsed && "items-center")}>
          {sectionItems[0]?.sectionLabel && !collapsed ? (
            <span className="px-2 pb-1 text-xs text-fg-subtle">{sectionItems[0].sectionLabel}</span>
          ) : null}
          {sectionItems.map((item) =>
            item.children?.length && !collapsed ? (
              <RailGroup key={item.id} item={item} activeId={activeId} onNavigate={onNavigate} />
            ) : item.children?.length ? (
              <RailGroupMenu
                key={item.id}
                item={item}
                activeId={activeId}
                onNavigate={onNavigate}
              />
            ) : (
              <RailLink
                key={item.id}
                item={item}
                active={isActive(item, activeId)}
                collapsed={collapsed}
                onNavigate={onNavigate}
              />
            ),
          )}
        </div>
      ))}
    </nav>
  );
}

function isActive(item: NavItem, activeId: string | null): boolean {
  return (
    item.id === activeId || Boolean(item.children?.some(({ id: childId }) => childId === activeId))
  );
}

/** The foot: the rail's own links (MCP), the analysis line in a project, and the account. */
function Foot({
  data,
  statics,
  collapsed,
  onShortcuts,
  onNavigate,
}: {
  data: ShellData;
  statics: SidebarProps["statics"];
  collapsed: boolean;
  onShortcuts: () => void;
  onNavigate?: () => void;
}) {
  const { session, scope, rail } = useShellRail(data, statics);
  const { footer } = railParts(rail.items);
  const { project } = scope;
  const { account } = session;
  if (footer.length === 0 && !project && !account) return null;
  return (
    <div className={FOOT_CLASS_NAME}>
      {/* Pinned under the list, so they stay in view when it scrolls. */}
      {footer.length > 0 ? (
        <nav
          aria-label={`${railLandmark(Boolean(project))} footer`}
          className={cn("flex flex-col gap-0.5 pb-2", collapsed && "items-center", DIM_FOR_SCOPE)}
        >
          {footer.map((item) => (
            <RailLink
              key={item.id}
              item={item}
              active={isActive(item, rail.activeId)}
              collapsed={collapsed}
              onNavigate={onNavigate}
            />
          ))}
        </nav>
      ) : null}
      {project ? <AnalysisFreshness projectId={project.id} collapsed={collapsed} /> : null}
      {account ? (
        <AccountMenu
          account={account}
          collapsed={collapsed}
          editionItems={statics.accountMenuItems}
          editionEndItems={statics.accountMenuEndItems}
          theme={session.theme}
          onShortcuts={onShortcuts}
        />
      ) : null}
    </div>
  );
}

/** The rail's landmark name: the project's rail, else the organization's (upstream's Sidebar). */
export function railLandmark(inProject: boolean): string {
  return inProject ? "Project" : "Organization";
}

/**
 * Tour anchors (`lib/console/onboarding/tour-steps.ts`): `nav-<id>` for every rail item, and
 * `agent-health` on that item.
 */
export function tourAnchor(item: NavItem): string {
  return item.id === "health" ? "agent-health" : `nav-${item.id}`;
}

function RailLink({
  item,
  active,
  collapsed,
  onNavigate,
}: {
  item: NavItem;
  active: boolean;
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  const Icon = NAV_ICONS[item.icon];
  const keepSource = useKeepSource();
  const link = (
    <Link
      href={item.href}
      prefetch={item.prefetchContent ? true : undefined}
      data-tour={tourAnchor(item)}
      {...iconMotionHandlers}
      aria-current={active ? "page" : undefined}
      aria-label={collapsed ? item.label : undefined}
      onClick={(event) => {
        keepSource(event, item.href);
        onNavigate?.();
      }}
      className={cn(
        "group flex h-[30px] items-center gap-2.5 rounded-md px-2 text-ui outline-none transition-colors duration-120 focus-visible:ring-2 focus-visible:ring-focus",
        collapsed && "w-8 justify-center px-0",
        active ? "bg-selected font-medium text-fg" : "text-fg-muted hover:bg-hover hover:text-fg",
        selectionLink(active),
      )}
    >
      <Icon
        aria-hidden
        data-nav-icon={item.icon}
        strokeWidth={1.5}
        className={cn(
          "size-4 shrink-0 transition-colors duration-120",
          active ? "text-accent-glyph" : "text-fg-subtle group-hover:text-fg-muted",
          selectionMark("icon", active),
        )}
      />
      {collapsed ? null : <span className="truncate">{item.label}</span>}
      <LinkPending reach="page" />
    </Link>
  );
  if (!collapsed) return link;
  return (
    <Tooltip
      content={item.label}
      side="right"
      shortcut={item.shortcut ? `G ${item.shortcut.toUpperCase()}` : undefined}
    >
      {link}
    </Tooltip>
  );
}

/**
 * A group in the collapsed rail: its icon opens a menu of its pages, so each page stays one click
 * away when the rail shows icons only.
 */
function RailGroupMenu({
  item,
  activeId,
  onNavigate,
}: {
  item: NavItem;
  activeId: string | null;
  onNavigate?: () => void;
}) {
  const Icon = NAV_ICONS[item.icon];
  const active = isActive(item, activeId);
  return (
    <Menu>
      <MenuTrigger
        aria-label={item.label}
        data-tour={tourAnchor(item)}
        {...iconMotionHandlers}
        className={cn(
          "group flex h-[30px] items-center w-8 justify-center rounded-md text-ui outline-none transition-colors duration-120 focus-visible:ring-2 focus-visible:ring-focus",
          active ? "bg-selected text-fg" : "text-fg-muted hover:bg-hover hover:text-fg",
        )}
      >
        <Icon
          aria-hidden
          data-nav-icon={item.icon}
          strokeWidth={1.5}
          className={cn(
            "size-4 shrink-0",
            active ? "text-accent-glyph" : "text-fg-subtle group-hover:text-fg-muted",
          )}
        />
      </MenuTrigger>
      <MenuContent side="right">
        <MenuGroup label={item.label}>
          {(item.children ?? []).map((child) => (
            <MenuLinkItem
              key={child.id}
              render={
                <Link href={child.href} prefetch={child.prefetchContent ? true : undefined} />
              }
              aria-current={child.id === activeId ? "page" : undefined}
              closeOnClick
              onClick={() => onNavigate?.()}
            >
              {child.label}
            </MenuLinkItem>
          ))}
        </MenuGroup>
      </MenuContent>
    </Menu>
  );
}

/**
 * An item with sub-pages. The row opens the group's landing page; the chevron folds the children
 * without navigating. Open while you are anywhere inside the group, so the rail shows where you are.
 */
function RailGroup({
  item,
  activeId,
  onNavigate,
}: {
  item: NavItem;
  activeId: string | null;
  onNavigate?: () => void;
}) {
  const children = item.children ?? [];
  const inside = item.id === activeId || children.some((child) => child.id === activeId);
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? inside;
  const Icon = NAV_ICONS[item.icon];
  const keepSource = useKeepSource();
  return (
    <div className={cn(SELECTION_BRANCH, "flex flex-col")}>
      <div className="group relative flex items-center">
        <Link
          href={item.href}
          prefetch={item.prefetchContent ? true : undefined}
          data-tour={tourAnchor(item)}
          {...iconMotionHandlers}
          aria-current={item.id === activeId ? "page" : undefined}
          onClick={(event) => {
            keepSource(event, item.href);
            setToggled(true);
            onNavigate?.();
          }}
          className={cn(
            "flex h-[30px] flex-1 items-center gap-2.5 rounded-md pr-8 pl-2 text-ui outline-none transition-colors duration-120 focus-visible:ring-2 focus-visible:ring-focus",
            item.id === activeId
              ? "bg-selected font-medium text-fg"
              : "text-fg-muted hover:bg-hover hover:text-fg",
            selectionLink(item.id === activeId),
          )}
        >
          <Icon
            aria-hidden
            data-nav-icon={item.icon}
            strokeWidth={1.5}
            className={cn(
              "size-4 shrink-0 transition-colors duration-120",
              inside ? "text-accent-glyph" : "text-fg-subtle group-hover:text-fg-muted",
              // The row's icon marks the whole group: lit while any of its pages loads.
              selectionMark("icon", inside, "branch"),
            )}
          />
          <span className="truncate">{item.label}</span>
          <LinkPending reach="page" />
        </Link>
        <button
          type="button"
          aria-expanded={open}
          aria-label={open ? `Collapse ${item.label}` : `Expand ${item.label}`}
          onClick={() => setToggled(!open)}
          className="absolute right-1 inline-flex size-6 items-center justify-center rounded text-fg-subtle outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus"
        >
          <ChevronRight
            aria-hidden
            className={cn(
              "size-3.5 transition-transform duration-160 ease-enter motion-reduce:transition-none",
              open && "rotate-90",
            )}
          />
        </button>
      </div>
      {/* Grid rows animate to the content's own height; inert keeps folded links out of the tab order. */}
      <div
        className={cn(
          "grid overflow-hidden transition-[grid-template-rows] duration-200 ease-enter motion-reduce:transition-none",
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
        inert={!open}
      >
        <div className="min-h-0">
          <ul className="ml-[17px] flex flex-col gap-0.5 border-l border-line pt-0.5 pl-2">
            {children.map((child) => {
              const active = child.id === activeId;
              return (
                <li key={child.id}>
                  <Link
                    href={child.href}
                    prefetch={child.prefetchContent ? true : undefined}
                    data-tour={tourAnchor(child)}
                    aria-current={active ? "page" : undefined}
                    onClick={(event) => {
                      keepSource(event, child.href);
                      onNavigate?.();
                    }}
                    className={cn(
                      "flex h-7 items-center gap-2 rounded-md px-2 text-ui outline-none transition-colors duration-120 focus-visible:ring-2 focus-visible:ring-focus",
                      active
                        ? "bg-selected font-medium text-fg"
                        : "text-fg-muted hover:bg-hover hover:text-fg",
                      selectionLink(active),
                    )}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "size-1 shrink-0 rounded-full",
                        active ? "bg-accent-mark" : "bg-line-strong",
                        selectionMark("dot", active),
                      )}
                    />
                    <span className="truncate">{child.label}</span>
                    <LinkPending reach="page" />
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}

/**
 * A plain click from Health, Tasks or Intents to another of them keeps the page's `?source=`
 * (FCI-85). Read at click time, so the shell never reads the query while it renders. A click with a
 * modifier key opens the link as it is. The router is read from its context, which is null where no
 * app router is mounted (the rail's placeholder, FCI-98): the links are then plain links.
 */
function useKeepSource(): (event: React.MouseEvent<HTMLAnchorElement>, href: string) => void {
  const router = useContext(AppRouterContext);
  return (event, href) => {
    if (!router || event.defaultPrevented || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const next = carriedHref(href, window.location.pathname, window.location.search);
    if (next === href) return;
    event.preventDefault();
    router.push(next);
  };
}
