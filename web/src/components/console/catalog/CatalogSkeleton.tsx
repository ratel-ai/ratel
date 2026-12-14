import { PageHeader } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { catalogCrumbs } from "@/lib/console/crumbs";
import { type ToolsSkillsTab, ToolsSkillsTabsSkeleton } from "./ToolsSkillsTabs";

/** The Catalog's one line, the same in the page and its skeleton. */
export const CATALOG_DESCRIPTION =
  "Every tool and skill your agent can use, and how each one is found.";

/** The header each Catalog page draws while it loads: its own, its buttons' places held. */
const HEADERS: Record<
  "home" | "tools" | "skills" | "prompts" | "models",
  {
    title: string;
    crumbs: ReturnType<typeof catalogCrumbs> | undefined;
    description: string | undefined;
    buttons: number;
    tab?: ToolsSkillsTab;
  }
> = {
  home: { title: "Context", crumbs: undefined, description: CATALOG_DESCRIPTION, buttons: 1 },
  tools: {
    title: "Tools & Skills",
    crumbs: catalogCrumbs(),
    description: undefined,
    buttons: 0,
    tab: "Tools",
  },
  skills: {
    title: "Tools & Skills",
    crumbs: catalogCrumbs(),
    description: undefined,
    buttons: 1,
    tab: "Skills",
  },
  prompts: { title: "Prompts", crumbs: catalogCrumbs(), description: undefined, buttons: 1 },
  models: { title: "Models", crumbs: catalogCrumbs(), description: undefined, buttons: 1 },
};

/**
 * Catalog while it loads, in its own shape: the page's real header (nothing in it waits on data;
 * its buttons' places are held), then the tree beside the detail, or the numbers above a table.
 */
export function CatalogSkeleton({ page }: { page: keyof typeof HEADERS }) {
  const variant = page === "home" ? "explorer" : "table";
  const header = HEADERS[page];
  return (
    <div data-page="v2" role="status" aria-busy="true" className="flex min-h-full flex-col">
      <span className="sr-only">Loading catalog…</span>
      <PageHeader
        title={header.title}
        crumbs={header.crumbs}
        description={header.description}
        tabs={header.tab ? <ToolsSkillsTabsSkeleton active={header.tab} /> : undefined}
        actions={Array.from({ length: header.buttons }, (_, index) => (
          <Skeleton key={index} className="h-8 w-28" />
        ))}
      />
      {variant === "explorer" ? (
        <div aria-hidden className="flex min-h-0 flex-1">
          <div className="flex w-80 shrink-0 flex-col gap-2 border-r border-line p-3 max-md:hidden">
            <Skeleton className="h-8 w-full" />
            {Array.from({ length: 12 }, (_, index) => (
              <Skeleton key={index} className={index % 4 === 0 ? "h-5 w-24" : "ml-4 h-5 w-40"} />
            ))}
          </div>
          <div className="flex flex-1 flex-col gap-4 p-8">
            <Skeleton className="h-5 w-56" />
            <Skeleton className="h-4 w-full max-w-xl" />
            <Skeleton className="h-24 w-full max-w-3xl" />
          </div>
        </div>
      ) : (
        <div aria-hidden className="flex flex-col gap-6 px-6 py-6 lg:px-8">
          <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line bg-clip-padding lg:grid-cols-4">
            {Array.from({ length: 4 }, (_, index) => (
              <div key={index} className="flex h-24 flex-col gap-2 bg-app p-4">
                <Skeleton className="h-3 w-16" />
                <Skeleton className="h-7 w-20" />
              </div>
            ))}
          </div>
          <Skeleton className="h-8 w-72" />
          <div className="divide-y divide-line rounded-lg border border-line bg-raised">
            {Array.from({ length: 10 }, (_, index) => (
              <div key={index} className="flex h-9 items-center gap-4 px-4">
                <Skeleton className="h-3.5 w-40" />
                <Skeleton className="h-3.5 flex-1" />
                <Skeleton className="h-3.5 w-16" />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
