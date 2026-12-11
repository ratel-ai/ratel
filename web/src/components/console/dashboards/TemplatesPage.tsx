"use client";

import { Badge } from "@ratel/design-system/badge";
import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { SearchInput } from "@ratel/design-system/filter-bar";
import { LinkPending } from "@ratel/design-system/link-pending";
import { SELECTION_SCOPE, selectionLink } from "@ratel/design-system/link-selection";
import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Panel, usePeek } from "@ratel/design-system/panel";
import { Pending } from "@ratel/design-system/pending";
import { DIM_FOR_REGION, PENDING_REGION } from "@ratel/design-system/pending-reach";
import { Select } from "@ratel/design-system/select";
import { EmptyState } from "@ratel/design-system/states";
import { ChevronLeft, ChevronRight, CircleAlert, SearchX } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useOptimistic, useRef, useState, useTransition } from "react";
import { dashboardsCrumbs } from "@/lib/console/crumbs";
import { dashboardHref, dashboardTemplatesHref } from "@/lib/views/dashboards/links";
import {
  BROWSE_PAGE_SIZES,
  type BrowseResult,
  type BrowseUrlQuery,
  browseSearchParams,
  parseBrowseQuery,
  searchedUrlQuery,
} from "@/lib/views/dashboards/templates/browse";
import type { TemplateCard } from "@/lib/views/dashboards/templates/types";
import { TEMPLATES_DESCRIPTION } from "./DashboardsSkeletons";
import { ChartIcon, ChartKinds, chartLabel } from "./TemplateChartKinds";
import { useDashboardAction } from "./use-dashboard-action";

/** The URL parameter of the open preview. */
const PREVIEW_PARAM = "template";
/** How long typing waits before the search goes to the URL. */
const SEARCH_DELAY_MS = 250;

/** The settings section where a trace property is indexed. */
const PROPERTIES_HREF = (projectId: string) =>
  `/project/${encodeURIComponent(projectId)}/settings#trace-properties`;

/**
 * The templates page (decision `templates-page`): search, category chips with counts, a grid of
 * cards and pages, all kept in the URL. A click on a card opens its preview; a double click, or
 * `Use template` in the preview, makes the dashboard one time and opens it.
 */
export function TemplatesPage({
  projectId,
  query,
  result,
  all,
  properties,
  canUse,
}: {
  projectId: string;
  query: BrowseUrlQuery;
  result: BrowseResult<TemplateCard>;
  /** Every card: the preview of one that is not on this page still opens. */
  all: readonly TemplateCard[];
  /** The project's indexed trace properties, for By customer. */
  properties: readonly string[];
  /** False in a support session: it may look but not change. */
  canUse: boolean;
}) {
  const router = useRouter();
  const preview = usePeek(PREVIEW_PARAM);
  const { change, saving } = useDashboardAction(projectId);
  // A state update lands after the click: the ref stops a second dashboard before it does.
  const making = useRef(false);
  const [text, setText] = useState(query.search);
  // A search, a category, a page or a page size reloads the grid, which dims meanwhile.
  const [browsing, startBrowsing] = useTransition();
  const [pageSize, showPageSize] = useOptimistic(result.pageSize);
  // A dashboard made from a template opens: the cards stay busy until it has.
  const [opening, startOpening] = useTransition();
  const busy = saving || opening;

  const href = (next: Partial<BrowseUrlQuery>) =>
    dashboardTemplatesHref(projectId, browseSearchParams({ ...query, page: 1, ...next }));

  // Back and Forward change the search: the field follows the URL. A server answer to a search
  // that was typed does not, so a late answer never takes back what is typed after it.
  useEffect(() => {
    const follow = () =>
      setText(
        parseBrowseQuery(Object.fromEntries(new URLSearchParams(window.location.search))).search,
      );
    window.addEventListener("popstate", follow);
    return () => window.removeEventListener("popstate", follow);
  }, []);
  useEffect(() => {
    // The URL is read when the timer fires, so a chip or page clicked in the meantime stays.
    // A typed search replaces the address: Back goes to the page before the typing.
    const timer = setTimeout(() => {
      const next = searchedUrlQuery(window.location.search, text);
      if (next !== null)
        startBrowsing(() =>
          router.replace(dashboardTemplatesHref(projectId, next), { scroll: false }),
        );
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [text, router, projectId]);

  async function use(template: TemplateCard, property?: string) {
    if (making.current || !canUse) return;
    if (template.property && !property) {
      preview.open(template.id);
      return;
    }
    making.current = true;
    const id = await change({
      action: "create-template",
      template: template.id,
      ...(property ? { property } : {}),
    });
    // Once made, the dashboard opens: no click makes a second one. After a refusal one may try again.
    if (id) startOpening(() => router.push(dashboardHref(projectId, id)));
    else making.current = false;
  }

  const open = all.find(({ id }) => id === preview.id) ?? null;
  const shown = result.items.findIndex(({ id }) => id === preview.id);
  const step = (by: 1 | -1) => {
    const next = result.items[shown + by];
    if (next) preview.open(next.id);
  };
  const first = (result.page - 1) * result.pageSize + 1;

  return (
    <Page>
      <PageHeader
        title="Templates"
        crumbs={dashboardsCrumbs(projectId)}
        description={TEMPLATES_DESCRIPTION}
      />
      <PageBody className={cn("gap-5", PENDING_REGION)}>
        <Pending when={browsing} reach="region" />
        <Pending when={opening} reach="page" />
        <div className="flex flex-col gap-3">
          <SearchInput
            value={text}
            onValueChange={setText}
            label="Search templates"
            placeholder="Search by name, widget or topic"
            className="max-w-md"
          />
          <nav aria-label="Categories" className={cn("flex flex-wrap gap-1.5", SELECTION_SCOPE)}>
            <CategoryChip
              href={href({ category: null })}
              label="All"
              count={result.categories.reduce((sum, { count }) => sum + count, 0)}
              current={query.category === null}
            />
            {result.categories.map(({ category, count }) => (
              <CategoryChip
                key={category}
                href={href({ category })}
                label={category}
                count={count}
                current={query.category === category}
              />
            ))}
          </nav>
        </div>

        {result.total === 0 ? (
          <EmptyState
            icon={SearchX}
            title="No template matches"
            description={`Nothing matches “${query.search}”${query.category ? ` in ${query.category}` : ""}.`}
            action={
              <Button
                variant="primary"
                onClick={() => {
                  setText("");
                  startBrowsing(() =>
                    router.push(href({ search: "", category: null }), { scroll: false }),
                  );
                }}
              >
                Clear filters
              </Button>
            }
            className={cn("rounded-lg border border-dashed border-line", DIM_FOR_REGION)}
          />
        ) : (
          <ul
            aria-label="Templates"
            className={cn("grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3", DIM_FOR_REGION)}
          >
            {result.items.map((template) => (
              <li key={template.id} className="flex">
                <TemplateCardButton
                  template={template}
                  selected={preview.id === template.id}
                  disabled={busy}
                  onOpen={() => preview.open(template.id)}
                  onUse={() => void use(template)}
                />
              </li>
            ))}
          </ul>
        )}

        {result.total > 0 ? (
          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4 text-ui text-fg-muted">
            <span className="tabular-nums">
              {first}–{first + result.items.length - 1} of {result.total}
            </span>
            <div className="flex flex-wrap items-center gap-3">
              <Select
                aria-label="Templates per page"
                className="w-32"
                options={BROWSE_PAGE_SIZES.map((size) => ({
                  value: String(size),
                  label: `${size} per page`,
                }))}
                value={String(pageSize)}
                onValueChange={(size) =>
                  startBrowsing(() => {
                    showPageSize(Number(size));
                    router.push(href({ pageSize: Number(size) }), { scroll: false });
                  })
                }
              />
              <nav aria-label="Pages" className="flex items-center gap-1">
                <PageLink
                  href={href({ page: result.page - 1 })}
                  disabled={result.page <= 1}
                  label="Previous page"
                >
                  <ChevronLeft className="size-4" aria-hidden />
                </PageLink>
                <span className="min-w-20 text-center tabular-nums">
                  Page {result.page} of {result.pageCount}
                </span>
                <PageLink
                  href={href({ page: result.page + 1 })}
                  disabled={result.page >= result.pageCount}
                  label="Next page"
                >
                  <ChevronRight className="size-4" aria-hidden />
                </PageLink>
              </nav>
            </div>
          </footer>
        ) : null}
      </PageBody>

      <Panel
        open={open !== null}
        onOpenChange={(next) => {
          if (!next) preview.close();
        }}
        title={open?.name ?? ""}
        subtitle={open ? `${open.category} · ${widgetCount(open.widgets.length)}` : null}
        {...(shown > 0 ? { onPrevious: () => step(-1) } : {})}
        {...(shown >= 0 && shown < result.items.length - 1 ? { onNext: () => step(1) } : {})}
      >
        {open ? (
          <TemplatePreview
            key={open.id}
            projectId={projectId}
            template={open}
            properties={properties}
            canUse={canUse}
            busy={busy}
            onUse={(property) => void use(open, property)}
          />
        ) : null}
      </Panel>
    </Page>
  );
}

function CategoryChip({
  href,
  label,
  count,
  current,
}: {
  href: string;
  label: string;
  count: number;
  current: boolean;
}) {
  return (
    <Link
      href={href}
      scroll={false}
      aria-current={current ? "page" : undefined}
      className={cn(
        "inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-ui outline-none focus-visible:ring-2 focus-visible:ring-focus",
        current
          ? "border-line-active bg-selected font-medium text-fg"
          : "border-line text-fg-muted hover:border-line-strong hover:bg-hover hover:text-fg",
        selectionLink(current),
        // The chip clicked takes the current border at once; the current one lets go of it.
        "has-[[data-link-pending]]:border-line-active",
        current &&
          "group-has-[[data-link-pending]]/selection:not-has-[[data-link-pending]]:border-line",
      )}
    >
      <LinkPending reach="region" />
      {label}
      <span className={cn("tabular-nums", current ? "text-fg-muted" : "text-fg-faint")}>
        {count}
      </span>
    </Link>
  );
}

/** A card: a click opens its preview, a double click uses it. */
function TemplateCardButton({
  template,
  selected,
  disabled,
  onOpen,
  onUse,
}: {
  template: TemplateCard;
  selected: boolean;
  disabled: boolean;
  onOpen: () => void;
  onUse: () => void;
}) {
  const nameId = useId();
  const aboutId = useId();
  return (
    <button
      type="button"
      aria-labelledby={nameId}
      aria-describedby={aboutId}
      aria-haspopup="dialog"
      disabled={disabled}
      onClick={onOpen}
      onDoubleClick={onUse}
      className={cn(
        "group flex w-full flex-col rounded-lg border bg-raised text-left outline-none transition-colors",
        "hover:border-line-strong focus-visible:ring-2 focus-visible:ring-focus disabled:cursor-progress",
        selected ? "border-line-active" : "border-line",
      )}
    >
      <span className="flex flex-1 flex-col gap-2 p-4">
        <span className="flex items-center gap-2">
          <Badge>{template.category}</Badge>
          {template.isDefault ? <Badge>Added by default</Badge> : null}
        </span>
        <span id={nameId} className="text-sm font-semibold text-fg">
          {template.name}
        </span>
        <span id={aboutId} className="line-clamp-2 text-ui text-fg-muted">
          {template.description}
        </span>
        {template.has ? null : <Missing reasons={template.missing} />}
      </span>
      <span className="flex items-center justify-between gap-2 border-t border-line px-4 py-2.5 text-xs text-fg-subtle">
        <span className="tabular-nums">{widgetCount(template.widgets.length)}</span>
        <ChartKinds widgets={template.widgets} />
      </span>
    </button>
  );
}

/** The preview: what the template holds, and `Use template`. */
function TemplatePreview({
  projectId,
  template,
  properties,
  canUse,
  busy,
  onUse,
}: {
  projectId: string;
  template: TemplateCard;
  properties: readonly string[];
  canUse: boolean;
  busy: boolean;
  onUse: (property?: string) => void;
}) {
  const [property, setProperty] = useState(properties[0] ?? "");
  const blocked = !canUse || (template.property && !property);
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <Badge>{template.category}</Badge>
          {template.isDefault ? <Badge>Added by default</Badge> : null}
        </div>
        <p className="text-sm text-fg-muted">{template.description}</p>
        {template.has ? null : <Missing reasons={template.missing} long={!template.property} />}
      </div>

      {template.property ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-ui font-medium text-fg">Group by</span>
          {properties.length === 0 ? (
            <p className="text-ui text-fg-muted">
              It groups by an indexed trace property, and this project has none.{" "}
              <Link href={PROPERTIES_HREF(projectId)} className="font-medium text-fg underline">
                Index a trace property
              </Link>
            </p>
          ) : (
            <>
              <Select
                aria-label="The trace property to group by"
                className="w-full"
                options={properties.map((name) => ({ value: name, label: name }))}
                value={property}
                onValueChange={(name) => setProperty(String(name))}
              />
              <p className="text-xs text-fg-subtle">
                Each widget shows one row or line per value of this property.
              </p>
            </>
          )}
        </div>
      ) : null}

      <section aria-label="Widgets" className="flex flex-col gap-2">
        <h3 className="text-ui font-medium text-fg">{widgetCount(template.widgets.length)}</h3>
        <ol className="flex flex-col divide-y divide-line rounded-lg border border-line">
          {template.widgets.map((widget, index) => (
            <li
              // A template may hold two widgets of one title.
              // biome-ignore lint/suspicious/noArrayIndexKey: the list is fixed
              key={index}
              className="flex items-center gap-3 px-3 py-2"
            >
              <ChartIcon chart={widget.chart} className="size-4 shrink-0 text-fg-subtle" />
              <span className="min-w-0 flex-1 truncate text-ui text-fg">
                {template.property
                  ? widget.title.replace(/property$/, property || "property")
                  : widget.title}
              </span>
              <span className="shrink-0 text-xs text-fg-subtle">{chartLabel(widget.chart)}</span>
            </li>
          ))}
        </ol>
      </section>

      <div className="flex flex-col gap-2">
        <Button
          variant="primary"
          loading={busy}
          disabled={blocked}
          onClick={() => onUse(template.property ? property : undefined)}
        >
          Use template
        </Button>
        <p className="text-xs text-fg-subtle">
          {canUse
            ? "Makes a new dashboard with these widgets and opens it."
            : "A support session cannot make a dashboard."}
        </p>
      </div>
    </div>
  );
}

function PageLink({
  href,
  disabled,
  label,
  children,
}: {
  href: string;
  disabled: boolean;
  label: string;
  children: React.ReactNode;
}) {
  const className = "inline-flex size-7 items-center justify-center rounded-md border border-line";
  if (disabled)
    return (
      <span className={cn(className, "text-fg-faint")}>
        {children}
        <span className="sr-only">{label}</span>
      </span>
    );
  return (
    <Link
      href={href}
      scroll={false}
      aria-label={label}
      className={cn(
        className,
        "text-fg-muted outline-none hover:bg-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-focus",
      )}
    >
      {children}
      <LinkPending reach="region" />
    </Link>
  );
}

function Missing({ reasons, long = false }: { reasons: readonly string[]; long?: boolean }) {
  return (
    <span className="flex items-start gap-1.5 text-xs text-warning">
      <CircleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
      <span>
        {reasons.join(". ")}.
        {long ? " The dashboard still works: its widgets fill in once the data arrives." : null}
      </span>
    </span>
  );
}

function widgetCount(count: number): string {
  return `${count} ${count === 1 ? "widget" : "widgets"}`;
}
