"use server";

import { findProjectScope } from "@/lib/console/scope/project-scope";
import { reservedKeyProblem } from "@/lib/contracts/json-text";
import { isDbConfigured } from "@/lib/platform/db/client";
import { getLogger } from "@/lib/platform/logger";
import { withProjectLogContext } from "@/lib/platform/project-log-context";
import { parseProjectUuid } from "@/lib/platform/projects/queries";
import { reportServerException } from "@/lib/platform/telemetry";
import { logTimed } from "@/lib/platform/timed-log";
import {
  changeDashboard,
  type DashboardActionInput,
  type DashboardActionResult,
} from "@/lib/views/dashboards/actions";
import { loadWidget } from "@/lib/views/dashboards/data";
import { type DashboardDocument, exportDashboard } from "@/lib/views/dashboards/document";
import {
  dashboardFiltersSchema,
  filtersProblem,
  filtersRefusal,
} from "@/lib/views/dashboards/filters";
import { parseWidget } from "@/lib/views/dashboards/parse-widget";
import { resolveWidgetRange } from "@/lib/views/dashboards/range";
import * as store from "@/lib/views/dashboards/store";
import { isBroken } from "@/lib/views/dashboards/stored-widget";
import type { WidgetResult } from "@/lib/views/dashboards/types";
import { scorerNames } from "@/lib/views/scorers/picker";
import { consoleDashboardDeps } from "./dashboard-deps";

const logger = getLogger("dashboards/actions");

export async function changeDashboardAction(
  input: DashboardActionInput,
): Promise<DashboardActionResult> {
  if (!isDbConfigured()) return { ok: false, error: "No database is connected." };
  try {
    return await changeDashboard(input, consoleDashboardDeps());
  } catch (err) {
    logger.error({ err }, "dashboard change failed");
    reportServerException(err, "system:dashboards", { operation: "dashboard_change" });
    return { ok: false, error: "Could not save the change. Try again." };
  }
}

export type DashboardExport =
  | {
      ok: true;
      document: DashboardDocument;
      /** Broken widgets the document leaves out. */
      leftOut: number;
    }
  | { ok: false; error: string };

/** The saved dashboard as a document. */
export async function exportDashboardAction(
  projectId: string,
  dashboardId: string,
): Promise<DashboardExport> {
  if (!isDbConfigured()) return { ok: false, error: "No database is connected." };
  const scope = await findProjectScope(projectId);
  if (!scope) return { ok: false, error: "You cannot read this project." };
  const id = parseProjectUuid(dashboardId);
  try {
    const dashboard = id ? await store.getDashboard(scope.project.id, id) : null;
    if (!dashboard) return { ok: false, error: "This dashboard no longer exists." };
    return {
      ok: true,
      document: exportDashboard(dashboard, await scorerNames(scope.project.id)),
      leftOut: dashboard.widgets.filter(isBroken).length,
    };
  } catch (err) {
    logger.error({ err }, "dashboard export failed");
    reportServerException(err, "system:dashboards", { operation: "dashboard_export" });
    return { ok: false, error: "The dashboard could not be read. Try again." };
  }
}

export type WidgetPreview = { ok: true; result: WidgetResult } | { ok: false; error: string };

/**
 * The editor's live preview: the numbers a widget would show, before it is saved. Explore runs
 * its queries here. Each run logs one `console_query_run` line: the organization, the project,
 * the kind of query (`sql` is RQL), the result (`ok`, `refused` with its code, or `failed`) and
 * the time. No query text.
 */
export async function previewWidgetAction(
  projectId: string,
  widget: unknown,
  range: { preset: string; from: string; to: string },
  filters: unknown,
): Promise<WidgetPreview> {
  if (!isDbConfigured()) return { ok: false, error: "No database is connected." };
  const scope = await findProjectScope(projectId);
  if (!scope) return { ok: false, error: "You cannot read this project." };
  const parsed = parseWidget(widget);
  if (!parsed.ok) return parsed;
  const window = resolveWidgetRange(
    { range: String(range.preset), from: String(range.from), to: String(range.to) },
    new Date(),
  );
  const reserved = reservedKeyProblem(filters);
  if (reserved) return { ok: false, error: reserved };
  const filter = dashboardFiltersSchema.safeParse(filters);
  if (!filter.success) return { ok: false, error: filtersRefusal(filter.error) };
  const problem = filtersProblem([parsed.widget.query], filter.data);
  if (problem) return { ok: false, error: problem };
  const project = scope.project.id;
  const result = await withProjectLogContext(project, () =>
    logTimed(
      "console_query_run",
      { project_id: project, query_kind: parsed.widget.query.kind },
      () =>
        loadWidget(project, parsed.widget, { ...window, filter: filter.data, content: "allowed" }),
      (read) =>
        read === null
          ? { result: "failed" }
          : read.kind === "refused"
            ? { result: "refused", error_code: read.code }
            : { result: "ok" },
    ),
  );
  return result ? { ok: true, result } : { ok: false, error: "The numbers could not be read." };
}
