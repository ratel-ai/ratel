import { cn } from "@ratel/design-system/cn";
import { composition } from "@/lib/composition";
import { railShape } from "@/lib/console/shell-view";
import {
  CollapsePlaceholder,
  ExpandPlaceholder,
  FootPlaceholder,
  RailPlaceholder,
  SEARCH_BOX_CLASS_NAME,
  SearchBoxContent,
  SearchIconPlaceholder,
  SidebarLayout,
  SwitcherPlaceholder,
} from "./SidebarParts";

/**
 * The console while the edition's access gate decides, on a hard load or an entry into the
 * console (`app/(console)/layout.tsx`): the rail as the shell draws it before its reads land (the
 * same parts and placeholders, `SidebarParts`), beside an empty page. Once the gate lets the reader
 * in, the shell swaps in with its own edges and search, and each part streams in where it was drawn.
 *
 * A static fallback knows neither the path nor the reader: it draws a project's rail at both widths,
 * and the root layout's `data-rail` (the rail's cookie, `railAttributes`) shows the reader's.
 */
export function ShellSkeleton() {
  const shape = railShape(
    {
      editionNav: composition.nav,
      organizationNav: composition.organizationNav,
      projectNav: composition.projectNav,
    },
    "/project/_",
  );
  const rail = (collapsed: boolean) => (
    <SidebarLayout
      collapsed={collapsed}
      head={
        <>
          <SwitcherPlaceholder collapsed={collapsed} />
          {collapsed ? null : <CollapsePlaceholder />}
        </>
      }
      tools={
        collapsed ? (
          <>
            <ExpandPlaceholder />
            <SearchIconPlaceholder />
          </>
        ) : (
          <span className={cn(SEARCH_BOX_CLASS_NAME, "pointer-events-none")}>
            <SearchBoxContent />
          </span>
        )
      }
      rail={<RailPlaceholder list={shape.list} activeId={null} collapsed={collapsed} />}
      foot={
        <FootPlaceholder footer={shape.footer} activeId={null} inProject collapsed={collapsed} />
      }
    />
  );
  return (
    <div className="flex min-h-dvh bg-app" aria-hidden data-shell-skeleton="">
      <div className="sticky top-0 hidden h-dvh w-60 shrink-0 border-r border-line bg-rail [[data-rail=collapsed]_&]:w-12 md:block">
        <div className="h-full [[data-rail=collapsed]_&]:hidden">{rail(false)}</div>
        <div className="hidden h-full [[data-rail=collapsed]_&]:block">{rail(true)}</div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="h-12 shrink-0 border-b border-line bg-rail md:hidden" />
      </div>
    </div>
  );
}
