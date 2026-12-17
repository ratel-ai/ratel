import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { HealthReportDocument } from "@/components/console/health/report/HealthReportDocument";
import { ReportToolbar } from "@/components/console/health/report/ReportToolbar";
import { buildHealthReport } from "@/components/console/health/report/report-model";
import "@/components/console/health/report/health-report.css";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { afterOutsideSupportSession } from "@/lib/platform/support-session";
import { trackProductEvent } from "@/lib/platform/telemetry";
import { applyPlanLimits, parseWindowDays } from "@/lib/readings/trace-signals/view";
import { sharedFixedWindowCache } from "@/lib/views/health/fixed-window-cache";
import { loadHealthPageModel } from "@/lib/views/health/page-model";
import { publicHealthModel } from "@/lib/views/health/public-model";
import { publicLoadOverrides } from "@/lib/views/health/shared-load";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.
// Remove this opt-out after verifying the segment passes validation without it.
// See: https://nextjs.org/docs/app/guides/migrating-to-cache-components
export const instant = false;

export const metadata: Metadata = { title: "Agent health report" };

/**
 * A member's printable Agent health report. Gated on its own (this route group inherits no
 * session check) and built from the redacted model: a PDF gets forwarded, so it never carries
 * example runs or user requests, whoever exports it.
 *
 * Owned (ADR-0004): the project comes from the console scope; the redacted model and its load
 * overrides are the ones the public share link uses (`views/health/shared-load`).
 */
export default async function HealthReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ days?: string; print?: string }>;
}) {
  if (!(await dbConfigured())) notFound();
  const [{ projectId }, { days, print }] = await Promise.all([params, searchParams]);
  const { project, organization, user } = await requireProjectScope(projectId);

  const limits = getAgentHealthLimits(organization);
  const windowDays = parseWindowDays(days, limits.agentHealthWindowDays);
  const loaded = await loadHealthPageModel(
    { projectId: project.id, windowDays },
    process.env.NODE_ENV,
    // No example turns, model-written task names without their descriptions, no ask insights.
    {
      ...publicLoadOverrides(limits),
      // A recent reading of the window is reused; a cold one is waited for.
      fixedWindowCache: sharedFixedWindowCache(),
    },
  );
  const model = publicHealthModel(
    applyPlanLimits(loaded, { ...limits, agentHealthEvidenceTurns: 0 }),
  );

  // Never inside an admin support session: the event would describe the
  // operator, or the customer they are viewing as, doing something they did not.
  await afterOutsideSupportSession(() =>
    trackProductEvent(
      "health_report_opened",
      { externalId: user.externalId, orgId: organization.id, projectId: project.id },
      { window_days: windowDays, surface: "member" },
    ),
  );

  const report = buildHealthReport(model, {
    projectName: project.name,
    organizationName: organization.name,
    generatedAt: new Date(),
  });
  return (
    <>
      <ReportToolbar autoPrint={print === "1"} />
      <HealthReportDocument report={report} />
    </>
  );
}
