import { BadgerMark } from "@ratel/design-system/badger-mark";
import { cn } from "@ratel/design-system/cn";
import { Kbd } from "@ratel/design-system/kbd";
import { SELECTION_SCOPE } from "@ratel/design-system/link-selection";
import { ChevronRight, ChevronsUpDown, PanelLeftClose, PanelLeftOpen, Search } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import type { NavItem } from "@/lib/console/navigation";
import { NAV_ICONS } from "./nav-icons";

/**
 * The rail's parts that need no read, shared by the rail (`Sidebar`) and the shell's skeleton: its
 * layout, the search box, and the placeholders each streamed part shows until it lands. Each
 * placeholder has its part's own size and place, so nothing moves when the part arrives.
 */

/** The rail, top to bottom: where you are, the tools, the links, then the foot. */
export function SidebarLayout({
  collapsed,
  head,
  tools,
  rail,
  foot,
}: {
  collapsed: boolean;
  head: ReactNode;
  tools: ReactNode;
  rail: ReactNode;
  foot: ReactNode;
}) {
  return (
    <div className={cn(SELECTION_SCOPE, "flex h-full min-h-0 flex-col")}>
      <div
        className={cn("flex h-13 shrink-0 items-center gap-1 px-2", collapsed && "justify-center")}
      >
        {head}
      </div>
      <div className={cn("flex shrink-0 flex-col gap-1 px-2 pb-2", collapsed && "items-center")}>
        {tools}
      </div>
      {rail}
      {foot}
    </div>
  );
}

/** The links' scrolling column; `consoleRevamp` spaces its sections wider (Gian's rail). */
export function railClassName(collapsed: boolean, revamp = false): string {
  return cn(
    "flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-2 py-1",
    revamp ? "gap-5" : "gap-4",
    collapsed && "items-center",
  );
}

/**
 * A section's heading: quieter and tighter with `consoleRevamp`. Both wear `fg-subtle`: `fg-faint`
 * is 4.47:1 on the light rail, under AA.
 */
export function sectionLabelClassName(revamp = false): string {
  return revamp
    ? "px-2 pb-1 text-xs text-fg-subtle"
    : "px-2 pt-1 pb-1 text-xs font-medium text-fg-subtle";
}

/**
 * A top-level row's size and weight. With `consoleRevamp` (Gian's rail) rows are 30px, the icon a
 * little further from the word, and only the current row is medium.
 */
export function railRowClassName(
  active: boolean,
  revamp = false,
  { group = false }: { group?: boolean } = {},
): string {
  const grow = group ? " flex-1" : "";
  if (!revamp) return `flex h-8${grow} items-center gap-2 font-medium`;
  return cn(`flex h-[30px]${grow} items-center gap-2.5`, active && "font-medium");
}

/** The foot, pinned under the links. */
export const FOOT_CLASS_NAME = "shrink-0 border-t border-line p-2";

export const SEARCH_BOX_CLASS_NAME =
  "flex h-8 w-full items-center gap-2 rounded-md border border-line bg-app px-2 text-ui text-fg-subtle outline-none transition-colors duration-120 hover:border-line-strong hover:text-fg-muted focus-visible:ring-2 focus-visible:ring-focus";

/** What the search box shows: the same words before and after the shell lands. */
export function SearchBoxContent() {
  return (
    <>
      <Search className="size-3.5 shrink-0" aria-hidden />
      <span className="flex-1 text-left">Search…</span>
      <Kbd>⌘K</Kbd>
    </>
  );
}

/** Consecutive items of one section, in rail order. */
export function railSections(items: readonly NavItem[]): { id: string; items: NavItem[] }[] {
  const out: { id: string; items: NavItem[] }[] = [];
  for (const item of items) {
    const id = item.section ?? "main";
    const last = out.at(-1);
    if (last?.id === id) last.items.push(item);
    else out.push({ id, items: [item] });
  }
  return out;
}

/** A word's place: a pulsing bar as wide as the word would be at the rail's size. */
function WordPlaceholder({ length, className }: { length: number; className?: string }) {
  const style: CSSProperties = { width: `${Math.max(3, length) * 0.55}em` };
  return (
    <span
      aria-hidden
      style={style}
      className={cn(
        "inline-block h-[1em] max-w-full animate-pulse rounded-md bg-hover align-middle motion-reduce:animate-none",
        className,
      )}
    />
  );
}

/** The switcher while the session loads: the mark, then the project and its organization. */
export function SwitcherPlaceholder({ collapsed }: { collapsed: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        "flex h-9 min-w-0 items-center gap-2 rounded-md px-1.5",
        collapsed ? "w-9 justify-center px-0" : "flex-1",
      )}
    >
      <span className="flex size-6 shrink-0 items-center justify-center">
        <BadgerMark className="h-3.5 w-auto text-brand-cream" />
      </span>
      {collapsed ? null : (
        <>
          <span className="min-w-0 flex-1">
            <span className="block text-ui">
              <WordPlaceholder length={18} />
            </span>
            <span className="block text-xs">
              <WordPlaceholder length={12} />
            </span>
          </span>
          <ChevronsUpDown className="size-3.5 shrink-0 text-fg-faint" />
        </>
      )}
    </span>
  );
}

/** An icon button's place, where the shell draws it before it can act (the skeleton). */
function IconPlaceholder({ icon }: { icon: ReactNode }) {
  return (
    <span
      aria-hidden
      className="inline-flex size-7 shrink-0 items-center justify-center text-fg-faint [&_svg]:size-4"
    >
      {icon}
    </span>
  );
}

export const CollapsePlaceholder = () => <IconPlaceholder icon={<PanelLeftClose />} />;
export const ExpandPlaceholder = () => <IconPlaceholder icon={<PanelLeftOpen />} />;
export const SearchIconPlaceholder = () => <IconPlaceholder icon={<Search />} />;

/** One link's place: its icon, and a bar as long as its name. The page being shown is selected. */
function RowPlaceholder({
  item,
  active,
  collapsed,
}: {
  item: NavItem;
  active: boolean;
  collapsed: boolean;
}) {
  const Icon = NAV_ICONS[item.icon];
  return (
    <span
      className={cn(
        "flex h-8 items-center gap-2 rounded-md px-2 text-ui",
        collapsed && "w-8 justify-center px-0",
        active && "bg-selected",
      )}
    >
      <Icon
        aria-hidden
        strokeWidth={1.5}
        className={cn("size-4 shrink-0", active ? "text-accent-glyph" : "text-fg-faint")}
      />
      {collapsed ? null : <WordPlaceholder length={item.label.length} />}
      {item.children?.length && !collapsed ? (
        <ChevronRight aria-hidden className="mr-0.5 ml-auto size-3.5 shrink-0 text-fg-faint" />
      ) : null}
    </span>
  );
}

/**
 * The links while the organization's switches load: the rail the path shows with every switch off
 * (`railShape`), its sections' names, each link's icon and the length of its name. A group is open
 * while the page is inside it, as the rail draws it.
 */
export function RailPlaceholder({
  list,
  activeId,
  collapsed,
}: {
  list: readonly NavItem[];
  activeId: string | null;
  collapsed: boolean;
}) {
  return (
    <div aria-hidden className={railClassName(collapsed)}>
      {railSections(list).map(({ id, items }) => (
        <div key={id} className={cn("flex flex-col gap-0.5", collapsed && "items-center")}>
          {items[0]?.sectionLabel && !collapsed ? (
            <span className={sectionLabelClassName(false)}>{items[0].sectionLabel}</span>
          ) : null}
          {items.map((item) => {
            const children = item.children ?? [];
            const inside = children.some((child) => child.id === activeId);
            return (
              <div key={item.id} className="flex flex-col">
                <RowPlaceholder item={item} active={item.id === activeId} collapsed={collapsed} />
                {inside && !collapsed ? (
                  <span className="ml-[17px] flex flex-col gap-0.5 border-l border-line pt-0.5 pl-2">
                    {children.map((child) => (
                      <span
                        key={child.id}
                        className={cn(
                          "flex h-7 items-center gap-2 rounded-md px-2 text-ui",
                          child.id === activeId && "bg-selected",
                        )}
                      >
                        <span
                          className={cn(
                            "size-1 shrink-0 rounded-full",
                            child.id === activeId ? "bg-accent-mark" : "bg-line-strong",
                          )}
                        />
                        <WordPlaceholder length={child.label.length} />
                      </span>
                    ))}
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

/**
 * The foot while the shell loads: its own links (MCP), in a project the analysis line, then the
 * account's avatar and name.
 */
export function FootPlaceholder({
  footer,
  activeId,
  inProject,
  collapsed,
}: {
  footer: readonly NavItem[];
  activeId: string | null;
  inProject: boolean;
  collapsed: boolean;
}) {
  return (
    <div aria-hidden className={FOOT_CLASS_NAME}>
      {footer.length > 0 ? (
        <div className={cn("flex flex-col gap-0.5 pb-2", collapsed && "items-center")}>
          {footer.map((item) => (
            <RowPlaceholder
              key={item.id}
              item={item}
              active={item.id === activeId}
              collapsed={collapsed}
            />
          ))}
        </div>
      ) : null}
      {inProject ? (
        collapsed ? (
          <span className="flex h-7 items-center justify-center">
            <span className="size-1.5 rounded-full bg-fg-faint" />
          </span>
        ) : (
          <span className="flex items-center gap-2 px-2 pb-1.5 text-xs">
            <span className="flex size-3.5 shrink-0 items-center justify-center">
              <span className="size-1.5 rounded-full bg-fg-faint" />
            </span>
            {/* A line of text's height, as the analysis line's words. */}
            <span className="block min-w-0">
              <WordPlaceholder length={26} />
            </span>
          </span>
        )
      ) : null}
      <span
        className={cn(
          "flex h-9 w-full min-w-0 items-center gap-2 px-1.5",
          collapsed && "justify-center px-0",
        )}
      >
        <span className="size-6 shrink-0 animate-pulse rounded-full bg-hover motion-reduce:animate-none" />
        {collapsed ? null : (
          <span className="text-ui">
            <WordPlaceholder length={16} />
          </span>
        )}
      </span>
    </div>
  );
}
