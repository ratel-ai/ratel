import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { Suspense } from "react";
import { fixLookups } from "@/components/console/health/v2/summary-model";
import { fixActions } from "@/components/console/self-corrections/fix-actions";
import { SelfCorrectionsSkeleton } from "@/components/console/self-corrections/SelfCorrectionsSkeleton";
import {
  SELF_CORRECTIONS_DESCRIPTION,
  SelfCorrectionsActions,
  SelfCorrectionsView,
} from "@/components/console/self-corrections/SelfCorrectionsView";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { insightsCrumbs } from "@/lib/console/crumbs";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { projectProfileFor } from "@/lib/readings/trace-signals/profile-store";
import { loadFixes } from "@/lib/views/fixes/load";
import type { FixesModel } from "@/lib/views/fixes/types";
import {
  loadSelfCorrectionsPage,
  unavailableSelfCorrectionsPage,
} from "@/lib/views/health/self-corrections/page-load";
import { NO_FILTERS, selfCorrectionsHref } from "@/lib/views/health/self-corrections/paths";
import { readSelfCorrectionsProgress, readSelfCorrectionsScope } from "./reads";

export const metadata = { title: "Self-corrections" };

type Search = Record<string, string | string[] | undefined>;

type SelfCorrectionsPageProps = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Search>;
};

/**
 * Insights › Self-corrections: how often the agent goes back on itself, where, what it said,
 * and what to change. Fixes are read beside the page so each fix opens where it is made; a
 * failed read of Fixes costs only those links. Owned (ADR-0004): the project comes from the
 * console scope.
 *
 * Synchronous: the header (its actions, the analysis status and the window, in a small Suspense)
 * and the body in its own, so a click shows the header before any read.
 */
export default function SelfCorrectionsPage({ params, searchParams }: SelfCorrectionsPageProps) {
  const route = Promise.all([params, searchParams]);
  return (
    <Page>
      <ConsoleHeader
        title="Self-corrections"
        crumbs={insightsCrumbs()}
        description={SELF_CORRECTIONS_DESCRIPTION}
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-40" />}>
            {route.then(([{ projectId }, search]) => (
              <HeaderActions projectId={projectId} search={search} />
            ))}
          </Suspense>
        }
      />
      <PageBody>
        <Suspense fallback={<SelfCorrectionsSkeleton />}>
          {route.then(([{ projectId }, search]) => (
            <SelfCorrectionsBody projectId={projectId} search={search} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

async function HeaderActions({ projectId, search }: { projectId: string; search: Search }) {
  const scope = await readSelfCorrectionsScope(projectId, search);
  if (!scope) return null;
  return (
    <SelfCorrectionsActions
      projectId={scope.project.id}
      progress={await readSelfCorrectionsProgress(scope.project.id)}
      windows={scope.windows}
    />
  );
}

async function SelfCorrectionsBody({ projectId, search }: { projectId: string; search: Search }) {
  const scope = await readSelfCorrectionsScope(projectId, search);
  if (!scope)
    return (
      <DatabaseUnavailableNotice>
        Self-corrections become available once setup finishes.
      </DatabaseUnavailableNotice>
    );
  const { project, organization, windowDays, filters } = scope;
  // What content the traces hold (ADR-0020): readings that need words say "Not measured" without them.
  const profile = await projectProfileFor(project.id);

  const distinctId = `project:${project.id}`;
  const [model, fixes, progress] = await Promise.all([
    loadOrFallback({
      operation: "self_corrections_page",
      distinctId,
      fallback: unavailableSelfCorrectionsPage(project.id, windowDays, filters),
      load: () => loadSelfCorrectionsPage({ projectId: project.id, windowDays, filters, profile }),
    }),
    loadOrFallback<Pick<FixesModel, "open" | "applied"> | null>({
      operation: "self_corrections_fixes",
      distinctId,
      fallback: null,
      load: () => loadFixes({ projectId: project.id, organization, topics: false }),
    }),
    readSelfCorrectionsProgress(project.id),
  ]);

  return (
    <SelfCorrectionsView
      model={model}
      clearHref={selfCorrectionsHref(project.id, { days: windowDays, filters: NO_FILTERS })}
      now={new Date().toISOString()}
      actions={fixActions(project.id, model.fixes, fixLookups(fixes))}
      progress={progress}
    />
  );
}
