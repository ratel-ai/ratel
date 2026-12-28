"use client";

import { Button } from "@ratel/design-system/button";
import { buttonVariants } from "@ratel/design-system/button-variants";
import { DataTable } from "@ratel/design-system/data-table";
import { Pending } from "@ratel/design-system/pending";
import { EmptyState } from "@ratel/design-system/states";
import { LayoutDashboard, LayoutTemplate, Plus, Upload } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { formatInteger, formatRelativeTime, MISSING } from "@/lib/synthesis/traces/v2/format";
import { BUILT_BY_ASK_PARAM } from "@/lib/views/ask/outcome";
import { dashboardHref, dashboardTemplatesHref } from "@/lib/views/dashboards/links";
import { CreateDashboardDialog } from "./CreateDashboardDialog";
import { ImportDialog } from "./ImportDialog";
import { useDashboardAction } from "./use-dashboard-action";

export interface DashboardRow {
  id: string;
  name: string;
  widgets: number;
  updatedAt: string;
  updatedBy: string | null;
}

/** Create, import and the dialogs they open: the header's actions and the empty list share them. */
function useDashboardCreation(projectId: string, ask: boolean) {
  const router = useRouter();
  const { change, saving } = useDashboardAction(projectId);
  const [naming, setNaming] = useState(false);
  const [importing, setImporting] = useState(false);
  // Opening a new dashboard: the dialog and its button stay loading until its page is on screen.
  const [opening, startOpening] = useTransition();
  const busy = saving || opening;
  const openDashboard = (href: string) =>
    startOpening(() => {
      setNaming(false);
      setImporting(false);
      router.push(href);
    });

  async function create(
    input: { action: "create"; name: string } | { action: "create-starter" },
  ): Promise<boolean> {
    const id = await change(input);
    if (!id) return false;
    openDashboard(dashboardHref(projectId, id));
    return true;
  }

  const dialogs = (
    <>
      <Pending when={opening} reach="page" />
      <CreateDashboardDialog
        open={naming}
        onOpenChange={setNaming}
        projectId={projectId}
        ask={ask}
        saving={busy}
        onCreateBlank={(name) => void create({ action: "create", name })}
        onBuilt={(id, askId) =>
          openDashboard(
            `${dashboardHref(projectId, id)}?${new URLSearchParams({ [BUILT_BY_ASK_PARAM]: askId })}`,
          )
        }
      />
      <ImportDialog
        open={importing}
        onOpenChange={setImporting}
        projectId={projectId}
        onImported={(id) => openDashboard(dashboardHref(projectId, id))}
      />
    </>
  );
  return {
    busy,
    naming,
    startNaming: () => setNaming(true),
    startImporting: () => setImporting(true),
    createStarter: () => void create({ action: "create-starter" }),
    dialogs,
  };
}

/**
 * The Dashboards header's actions: Browse templates and Import, and Create dashboard once there
 * are dashboards (the empty list offers it itself). The page draws them once it knows the list.
 */
export function DashboardsActions({
  projectId,
  hasDashboards,
  ask = false,
}: {
  projectId: string;
  hasDashboards: boolean;
  /** This deployment can draft widgets from words: Create dashboard can build one. */
  ask?: boolean;
}) {
  const { startNaming, startImporting, dialogs } = useDashboardCreation(projectId, ask);
  return (
    <>
      <Link
        href={dashboardTemplatesHref(projectId)}
        className={buttonVariants({ variant: "ghost", size: "sm" })}
      >
        <LayoutTemplate className="size-3.5" aria-hidden />
        Browse templates
      </Link>
      <Button variant="secondary" size="sm" onClick={startImporting}>
        <Upload className="size-3.5" aria-hidden />
        Import
      </Button>
      {hasDashboards ? (
        <Button variant="primary" size="sm" onClick={startNaming}>
          <Plus className="size-3.5" aria-hidden />
          Create dashboard
        </Button>
      ) : null}
      {dialogs}
    </>
  );
}

/** The project's dashboards, under the page's header. Creating one opens it. */
export function DashboardsListView({
  projectId,
  now,
  dashboards,
  ask = false,
}: {
  projectId: string;
  now: string;
  dashboards: readonly DashboardRow[];
  /** This deployment can draft widgets from words: Create dashboard can build one. */
  ask?: boolean;
}) {
  const router = useRouter();
  const { busy, naming, startNaming, createStarter, dialogs } = useDashboardCreation(
    projectId,
    ask,
  );

  return (
    <>
      {dashboards.length === 0 ? (
        <EmptyState
          icon={LayoutDashboard}
          title="No dashboards yet"
          description="Put the metrics you check every day on one page."
          action={
            <Button variant="primary" onClick={startNaming}>
              Create dashboard
            </Button>
          }
          secondary={
            <Button variant="secondary" loading={busy && !naming} onClick={createStarter}>
              Start from the traces overview
            </Button>
          }
        />
      ) : (
        <DataTable
          caption="Dashboards"
          rows={dashboards}
          rowKey={(row) => row.id}
          onRowOpen={(row) => router.push(dashboardHref(projectId, row.id))}
          columns={[
            {
              id: "name",
              header: "Name",
              cell: (row) => (
                <Link
                  href={dashboardHref(projectId, row.id)}
                  className="font-medium text-fg hover:underline"
                >
                  {row.name}
                </Link>
              ),
            },
            {
              id: "widgets",
              header: "Widgets",
              align: "right",
              width: "8rem",
              cell: (row) => formatInteger(row.widgets),
            },
            {
              id: "updated",
              header: "Last change",
              align: "right",
              width: "10rem",
              cell: (row) => (
                <time dateTime={row.updatedAt} title={row.updatedAt}>
                  {formatRelativeTime(row.updatedAt, now)}
                </time>
              ),
            },
            {
              id: "by",
              header: "Changed by",
              width: "14rem",
              className: "truncate",
              cell: (row) => row.updatedBy ?? MISSING,
            },
          ]}
        />
      )}
      {dialogs}
    </>
  );
}
