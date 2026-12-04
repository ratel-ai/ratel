"use client";

import type { ReactNode } from "react";
import { useSettled } from "@/components/console/dashboards/streamed";
import { TaskNamesProvider } from "@/components/console/dashboards/TaskNamesProvider";
import { PropertyChoicesProvider } from "@/components/console/properties/PropertyChoicesProvider";
import { ScorerPickerProvider } from "@/components/console/scorers/ScorerPickerProvider";
import type { RqlCompletionUsage } from "@/lib/synthesis/rql/domain/usage";
import { NO_PROPERTIES, type PropertyChoices } from "@/lib/views/dashboards/properties";
import { MAX_SCORERS } from "@/lib/views/scorers/config";
import type { ScorerPickerData } from "@/lib/views/scorers/picker";

/** What a dashboard's widget fields offer, besides the filter values (`loadWidgetForm`). */
export interface DashboardForm {
  scorers: ScorerPickerData;
  properties: PropertyChoices;
  usage: Promise<RqlCompletionUsage> | null;
  taskNames: Readonly<Record<string, string>>;
}

/**
 * Until the page's read lands: nothing to offer, and no scorer to create in its place (the
 * picker's unread state, as `UNREAD_SCORERS`, which lives with the server's read).
 */
const LOADING: DashboardForm = {
  scorers: {
    scorers: [],
    count: 0,
    limit: MAX_SCORERS,
    budget: { dailyUsd: 0, spentUsd: 0, leftUsd: 0 },
    unread: true,
  },
  properties: NO_PROPERTIES,
  usage: null,
  taskNames: {},
};

/**
 * The scorers, trace properties and task names of a dashboard for every form and widget below,
 * read once by the page. The page streams them: the dashboard is drawn first, and they fill in.
 */
export function DashboardFormProviders({
  projectId,
  form,
  children,
}: {
  projectId: string;
  form: DashboardForm | Promise<DashboardForm>;
  children: ReactNode;
}) {
  const { scorers, properties, usage, taskNames } = useSettled(form, LOADING);
  return (
    <ScorerPickerProvider projectId={projectId} data={scorers}>
      <PropertyChoicesProvider projectId={projectId} choices={properties} usage={usage}>
        <TaskNamesProvider names={taskNames}>{children}</TaskNamesProvider>
      </PropertyChoicesProvider>
    </ScorerPickerProvider>
  );
}
