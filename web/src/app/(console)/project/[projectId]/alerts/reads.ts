import { notFound } from "next/navigation";
import { cache } from "react";
import type { AlertItem } from "@/components/console/alerts/parts";
import { parseProjectUuid } from "@/lib/platform/projects/queries";
import { getAlertRule, listAlertRules } from "@/lib/views/alerts/store";
import type { AlertRule } from "@/lib/views/alerts/types";
import { readIncident } from "@/lib/views/incidents/page";
import { resolveAlertsPage } from "./context";

/**
 * The Alerts pages' reads, once per request (React `cache`): a page reads in more than one
 * Suspense (the header's data part and the body), and each asks here for the same rows.
 */

/** A rule as the pages hand it to the client: its dates are text. */
export function alertItem({ stateChangedAt, ...rule }: AlertRule): AlertItem {
  return { ...rule, stateChangedAt: stateChangedAt?.toISOString() ?? null };
}

/** The project's rules, or null without a database. */
export const readAlerts = cache(async (projectId: string) => {
  const page = await resolveAlertsPage(projectId);
  if (!page) return null;
  return { page, rules: await listAlertRules(page.projectId) };
});

/** One rule, or null without a database; not found for an id that names no rule of the project. */
export const readAlert = cache(async (projectId: string, ruleId: string) => {
  const page = await resolveAlertsPage(projectId);
  if (!page) return null;
  const id = parseProjectUuid(ruleId);
  const rule = id ? await getAlertRule(page.projectId, id) : null;
  if (!rule) notFound();
  return { page, rule };
});

/**
 * One incident as its page shows it, and the request's time it was read at; null without a
 * database; not found for an id that names no incident of the project.
 */
export const readIncidentPage = cache(async (projectId: string, incidentId: string) => {
  const page = await resolveAlertsPage(projectId);
  if (!page) return null;
  const id = parseProjectUuid(incidentId);
  const now = new Date();
  const incident = id ? await readIncident(page.projectId, id, { now }) : null;
  if (!incident) notFound();
  return { incident, now };
});
