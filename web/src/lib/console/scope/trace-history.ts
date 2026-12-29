import type { ConsoleHookOrganization } from "@/lib/contracts/console-hooks";
import { dbConfigured } from "@/lib/platform/db/request";
import { getLimits, type OrgLimitView } from "@/lib/platform/entitlements";
import { historyDaysOf } from "@/lib/synthesis/traces/v2/history-limit";
import { findProjectScope } from "./project-scope";

/** The trace history that the project's organization can open. */
export type TraceHistory = { days: number; organization: ConsoleHookOrganization };

/** Null: no limit. */
export function traceHistoryOf(organization: OrgLimitView & { slug: string }): TraceHistory | null {
  const days = historyDaysOf(getLimits(organization));
  return days === null
    ? null
    : { days, organization: { id: organization.id, slug: organization.slug } };
}

/** For a tab's header, which draws no data: null also when the reader has no such project. */
export async function readTraceHistory(projectId: string): Promise<TraceHistory | null> {
  if (!(await dbConfigured())) return null;
  const scope = await findProjectScope(projectId);
  return scope ? traceHistoryOf(scope.organization) : null;
}
