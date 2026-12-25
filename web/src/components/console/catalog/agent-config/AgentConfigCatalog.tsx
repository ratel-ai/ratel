"use client";

import { Button } from "@ratel/design-system/button";
import { type Column, DataTable, type SortDirection } from "@ratel/design-system/data-table";
import { FilterBar, FilterChip, SearchInput } from "@ratel/design-system/filter-bar";
import { Menu, MenuContent, MenuGroup, MenuItem, MenuTrigger } from "@ratel/design-system/menu";
import { PageBody, PageHeader } from "@ratel/design-system/page-header";
import { Panel, usePeek } from "@ratel/design-system/panel";
import { stepIndex } from "@ratel/design-system/peek";
import { StatRow } from "@ratel/design-system/stat-row";
import { Callout, EmptyState } from "@ratel/design-system/states";
import { toast } from "@ratel/design-system/toast";
import { Tooltip } from "@ratel/design-system/tooltip";
import { Filter, Plus, SearchX } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { type ReactNode, useMemo, useState, useTransition } from "react";
import type { AgentConfigKind, AgentConfigStatus } from "@/lib/catalog/agent-config/domain";
import type { ModelRecord, PromptRecord } from "@/lib/catalog/agent-config/serialize";
import { fmtDateTime, fmtExact, fmtRelative, plural } from "@/lib/console/catalog/format";
import { itemKey, withItemParam, withQueryParams } from "@/lib/console/catalog/item-id";
import { pageWindow, parsePage } from "@/lib/console/catalog/paging";
import { SkillStatusDot } from "../ProvenanceBadge";
import { TablePager } from "../TablePager";
import { useSearchParamState, useUrlWriter } from "../use-url-param";
import { ConfigActions, type ConfigTransition } from "./ConfigActions";
import type { DetailLayout } from "./ConfigDetail";
import { createItem, editItem, moveItem, type WriteResult } from "./client";
import { serverFieldErrors } from "./form";

type ConfigRecord = PromptRecord | ModelRecord;
type SortKey = "name" | "updated";

const STATUS_LABEL: Record<AgentConfigStatus, string> = {
  published: "Published",
  draft: "Draft",
  archived: "Archived",
};

export interface EditorProps<R> {
  record?: R;
  pending: boolean;
  notice: string | null;
  serverErrors: Record<string, string>;
  onCancel: () => void;
  onSubmit: (body: Record<string, unknown>) => void;
}

export interface AgentConfigCatalogProps<R extends ConfigRecord> {
  kind: AgentConfigKind;
  projectId: string;
  now: string;
  records: readonly R[];
  title: string;
  /** "prompt" / "model": the noun in buttons, toasts and counts. */
  noun: "prompt" | "model";
  createSubtitle: string;
  emptyDescription: string;
  /** The columns between Status and Updated. */
  columns: readonly Column<R>[];
  /** What the search box matches. */
  searchText: (record: R) => string;
  renderDetail: (record: R, layout: DetailLayout) => ReactNode;
  renderEditor: (props: EditorProps<R>) => ReactNode;
}

function parseView(params: URLSearchParams): {
  status: AgentConfigStatus | "all";
  sort: SortKey;
  direction: SortDirection;
} {
  const status = params.get("status");
  const sort = params.get("sort") === "name" ? "name" : "updated";
  const dir = params.get("dir");
  return {
    status: status === "published" || status === "draft" || status === "archived" ? status : "all",
    sort,
    direction: dir === "asc" || dir === "desc" ? dir : sort === "name" ? "asc" : "desc",
  };
}

/** Panel views, remembered while it animates closed so the exit never flashes another item. */
type PanelView = { mode: "create" } | { mode: "view" | "edit"; id: string };

/**
 * The Prompts or the Models page: every item with its status in one table, its detail in a Panel
 * (`?peek=`), the editor in the same Panel (`?new=1`, `?edit=1`), publish and archive in a menu
 * on the row and in the Panel. The same layout as the Skills page, so the Catalog reads as one.
 */
export function AgentConfigCatalog<R extends ConfigRecord>({
  kind,
  projectId,
  now,
  records,
  title,
  noun,
  createSubtitle,
  emptyDescription,
  columns,
  searchText,
  renderDetail,
  renderEditor,
}: AgentConfigCatalogProps<R>) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const write = useUrlWriter();
  const peek = usePeek();
  const view = parseView(searchParams);
  const [query, setQuery] = useSearchParamState("q", ["page"]);
  const [local, setLocal] = useState<{ from: readonly R[]; byId: Map<string, R> }>(() => ({
    from: records,
    byId: new Map(),
  }));
  // A server refresh brings new rows: what this page wrote since is in them.
  if (local.from !== records) setLocal({ from: records, byId: new Map() });
  const all = useMemo(() => {
    const merged = records.map((record) => local.byId.get(record.id) ?? record);
    const known = new Set(merged.map((record) => record.id));
    return [...[...local.byId.values()].filter((record) => !known.has(record.id)), ...merged];
  }, [records, local]);
  const byId = useMemo(() => new Map(all.map((record) => [record.id, record])), [all]);

  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const creating = searchParams.get("new") === "1";
  const editing = searchParams.get("edit") === "1";
  const root = `/project/${encodeURIComponent(projectId)}`;

  function apply(record: R) {
    setLocal((current) => ({
      from: current.from,
      byId: new Map(current.byId).set(record.id, record),
    }));
  }

  function resetForm() {
    setNotice(null);
    setServerErrors({});
    setFormError(null);
  }

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const rows = all.filter(
      (record) =>
        (view.status === "all" || record.status === view.status) &&
        (needle === "" || searchText(record).toLowerCase().includes(needle)),
    );
    const sign = view.direction === "asc" ? 1 : -1;
    return [...rows].sort((a, b) =>
      view.sort === "name"
        ? sign * a.name.localeCompare(b.name)
        : sign * a.updatedAt.localeCompare(b.updatedAt),
    );
  }, [all, query, view.status, view.sort, view.direction, searchText]);
  const range = pageWindow(filtered.length, parsePage(searchParams.get("page")));
  const visible = filtered.slice(range.offset, range.end);
  const counts = useMemo(
    () => ({
      published: all.filter((record) => record.status === "published").length,
      drafts: all.filter((record) => record.status === "draft").length,
      archived: all.filter((record) => record.status === "archived").length,
    }),
    [all],
  );

  const target = peek.id !== null ? (byId.get(peek.id) ?? null) : null;
  const live: PanelView | null = creating
    ? { mode: "create" }
    : target
      ? { mode: editing ? "edit" : "view", id: target.id }
      : null;
  const [lastView, setLastView] = useState<PanelView | null>(live);
  if (live && JSON.stringify(live) !== JSON.stringify(lastView)) setLastView(live);
  const panel = live ?? lastView;
  const shown = panel && panel.mode !== "create" ? (byId.get(panel.id) ?? null) : null;

  async function transition(record: R, next: ConfigTransition) {
    const from = record.status;
    const result = await moveItem<R>(kind, projectId, record.id, next, record.version);
    if (!result.ok) {
      toast({
        title: next === "publish" ? `Couldn't publish the ${noun}` : `Couldn't archive the ${noun}`,
        description: result.message,
        tone: "danger",
      });
      if (result.error === "version_conflict") router.refresh();
      return;
    }
    apply(result.data);
    // The row shows at once; the refresh clears the browser's copies of the pages that show it.
    // This relies on `router.refresh()` dropping the whole client cache in this Next version (it
    // bumps the segment cache and BFCache versions, not only this page's): that is what lets Back
    // show the new status. Check it again on a Next upgrade.
    startTransition(() => router.refresh());
    // Published and archived swap back exactly; nothing returns an item to draft.
    const back: ConfigTransition | null =
      from === "published" && next === "archive"
        ? "publish"
        : from === "archived" && next === "publish"
          ? "archive"
          : null;
    toast({
      title: next === "publish" ? `${capitalize(noun)} published` : `${capitalize(noun)} archived`,
      description:
        next === "publish"
          ? `${record.name} is live. Agents get it on their next check.`
          : `${record.name} is out. Agents use the fallback in their code.`,
      tone: "success",
      action: back
        ? {
            label: "Undo",
            onClick: () => {
              const latest = byId.get(record.id) ?? result.data;
              void moveItem<R>(kind, projectId, record.id, back, result.data.version).then(
                (undone) => {
                  if (undone.ok) {
                    apply(undone.data);
                    // As after the move: the refresh drops the whole client cache.
                    startTransition(() => router.refresh());
                  }
                  toast(
                    undone.ok
                      ? { title: "Undone", description: latest.name }
                      : { title: "Couldn't undo", description: undone.message, tone: "danger" },
                  );
                },
              );
            },
          }
        : undefined,
    });
  }

  function failed(result: Extract<WriteResult<R>, { ok: false }>) {
    if (result.error === "version_conflict") {
      // Still loading until the latest is here, then the editor shows it with the notice.
      startTransition(() => {
        setNotice(
          `This ${noun} changed since you opened it. We loaded the latest: review it and apply your edit again.`,
        );
        router.refresh();
      });
      return;
    }
    if (result.error === "name_conflict") {
      setServerErrors({ name: result.message });
      return;
    }
    if (result.issues) setServerErrors(serverFieldErrors(result.issues));
    setFormError(result.message);
  }

  function submit(body: Record<string, unknown>) {
    resetForm();
    startTransition(async () => {
      const result =
        panel?.mode === "edit" && shown
          ? await editItem<R>(kind, projectId, shown.id, body)
          : await createItem<R>(kind, projectId, body);
      if (!result.ok) return failed(result);
      // The row shows at once; the refresh only reconciles the table with the server.
      apply(result.data);
      toast({
        title: panel?.mode === "edit" ? `${capitalize(noun)} saved` : `${capitalize(noun)} created`,
        description: result.data.name,
        tone: "success",
      });
      write({ new: null, edit: null, peek: result.data.id });
      startTransition(() => router.refresh());
    });
  }

  const sortHref = (id: SortKey) => (direction: SortDirection) =>
    `${pathname}${withQueryParams(`?${searchParams.toString()}`, { sort: id, dir: direction, page: null })}`;
  const sortInPlace = (id: SortKey) => (direction: SortDirection) =>
    write({ sort: id, dir: direction, page: null });

  const tableColumns: readonly Column<R>[] = [
    {
      id: "name",
      header: "Name",
      sortHref: sortHref("name"),
      onSort: sortInPlace("name"),
      defaultDirection: "asc",
      cell: (record) => (
        <span className="block max-w-64 truncate font-mono text-xs">{record.name}</span>
      ),
    },
    {
      id: "status",
      header: "Status",
      className: "whitespace-nowrap",
      cell: (record) => <SkillStatusDot status={record.status} />,
    },
    ...columns,
    {
      id: "version",
      header: "Version",
      align: "right",
      hiddenBelow: "md",
      cell: (record) => fmtExact(record.version),
    },
    {
      id: "updated",
      header: "Changed",
      align: "right",
      sortHref: sortHref("updated"),
      onSort: sortInPlace("updated"),
      className: "whitespace-nowrap",
      cell: (record) => (
        <Tooltip content={fmtDateTime(record.updatedAt)}>
          <time dateTime={record.updatedAt}>{fmtRelative(record.updatedAt, now)}</time>
        </Tooltip>
      ),
    },
    {
      id: "actions",
      header: <span className="sr-only">Actions</span>,
      cell: (record) => (
        <ConfigActions
          noun={noun}
          name={record.name}
          status={record.status}
          onTransition={(next) => void transition(record, next)}
          onEdit={() => {
            resetForm();
            write({ peek: record.id, edit: "1", new: null });
          }}
        />
      ),
    },
  ];

  const openIndex = visible.findIndex((record) => record.id === peek.id);
  const step = (direction: 1 | -1) => {
    const next = visible[stepIndex(openIndex, direction, visible.length)];
    if (next) write({ peek: next.id, edit: null, new: null });
  };
  const narrowed = query.trim() !== "" || view.status !== "all";
  const startCreate = () => {
    resetForm();
    write({ new: "1", peek: null, edit: null });
  };
  const newButton = (
    <Button variant="primary" onClick={startCreate}>
      <Plus aria-hidden strokeWidth={1.5} />
      New {noun}
    </Button>
  );

  return (
    <>
      <PageHeader
        crumbs={[{ label: "Catalog", href: `${root}/catalogs` }]}
        title={title}
        actions={newButton}
      />
      <PageBody wide>
        {all.length === 0 ? (
          <EmptyState
            emblem
            title={`No ${noun}s yet`}
            description={emptyDescription}
            action={newButton}
          />
        ) : (
          <>
            <StatRow
              stats={[
                {
                  label: "Published",
                  value: fmtExact(counts.published),
                  hint: "what your agents get",
                },
                { label: "Drafts", value: fmtExact(counts.drafts) },
                { label: "Archived", value: fmtExact(counts.archived) },
              ]}
            />
            <section aria-label={title} className="flex scroll-mt-16 flex-col gap-3">
              <FilterBar
                search={
                  <SearchInput
                    value={query}
                    onValueChange={setQuery}
                    placeholder={`Search ${noun}s…`}
                    label={`Search ${noun}s`}
                  />
                }
                chips={
                  view.status !== "all" ? (
                    <FilterChip
                      field="Status is"
                      value={STATUS_LABEL[view.status]}
                      onRemove={() => write({ status: null, page: null })}
                    />
                  ) : null
                }
                addFilter={
                  <Menu>
                    <MenuTrigger render={<Button size="sm" variant="ghost" />}>
                      <Filter aria-hidden strokeWidth={1.5} />
                      Filter
                    </MenuTrigger>
                    <MenuContent>
                      <MenuGroup label="Status">
                        {(Object.keys(STATUS_LABEL) as AgentConfigStatus[]).map((status) => (
                          <MenuItem key={status} onClick={() => write({ status, page: null })}>
                            {STATUS_LABEL[status]}
                          </MenuItem>
                        ))}
                      </MenuGroup>
                    </MenuContent>
                  </Menu>
                }
                end={
                  <span className="text-xs text-fg-subtle tabular-nums">
                    {narrowed
                      ? `${fmtExact(filtered.length)} of ${plural(all.length, noun)}`
                      : plural(all.length, noun)}
                  </span>
                }
              />
              <DataTable
                caption={title}
                columns={tableColumns}
                rows={visible}
                rowKey={(record) => record.id}
                sort={{ id: view.sort, direction: view.direction }}
                selectedKey={peek.id}
                onRowOpen={(record) => {
                  resetForm();
                  write({ peek: record.id, edit: null, new: null });
                }}
                empty={
                  <EmptyState
                    icon={SearchX}
                    title={`No ${noun}s match`}
                    description={`Clear the search or the filter to see every ${noun}.`}
                    action={
                      <Button
                        size="sm"
                        onClick={() => {
                          setQuery("");
                          write({ status: null, page: null });
                        }}
                      >
                        Clear filters
                      </Button>
                    }
                  />
                }
              />
              <TablePager
                window={range}
                total={filtered.length}
                onPage={(page) => write({ page: page === 1 ? null : String(page) })}
              />
            </section>
          </>
        )}
      </PageBody>

      <Panel
        open={live !== null}
        onOpenChange={(next) => {
          if (!next) {
            resetForm();
            write({ peek: null, edit: null, new: null });
          }
        }}
        title={
          panel?.mode === "create" ? (
            `New ${noun}`
          ) : (
            <span className="font-mono">{shown?.name ?? ""}</span>
          )
        }
        subtitle={
          panel?.mode === "create" ? createSubtitle : panel?.mode === "edit" ? "Editing" : undefined
        }
        actions={
          shown && panel?.mode === "view" ? (
            <>
              <Link
                href={`${root}/catalogs${withItemParam("", itemKey(kind, shown.id))}`}
                className="rounded-md px-2 py-1 text-xs text-fg-muted hover:bg-hover hover:text-fg"
              >
                Show in catalog
              </Link>
              <ConfigActions
                noun={noun}
                name={shown.name}
                status={shown.status}
                onTransition={(next) => void transition(shown, next)}
                onEdit={() => {
                  resetForm();
                  write({ edit: "1" });
                }}
              />
            </>
          ) : null
        }
        onPrevious={panel?.mode === "view" ? () => step(-1) : undefined}
        onNext={panel?.mode === "view" ? () => step(1) : undefined}
      >
        {formError ? (
          <Callout tone="danger" title={`Couldn't save the ${noun}`} className="mb-4">
            {formError}
          </Callout>
        ) : null}
        {panel?.mode === "create" || (panel?.mode === "edit" && shown)
          ? renderEditor({
              record: panel.mode === "edit" ? (shown ?? undefined) : undefined,
              pending,
              notice,
              serverErrors,
              onCancel: () => {
                resetForm();
                write(panel.mode === "edit" ? { edit: null } : { new: null });
              },
              onSubmit: (body) => submit(body),
            })
          : shown
            ? renderDetail(shown, "panel")
            : null}
      </Panel>
    </>
  );
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}
