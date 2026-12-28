import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton } from "@ratel/design-system/states";
import { notFound } from "next/navigation";
import { cache, Suspense } from "react";
import { AgentFeedbackSkeleton } from "@/components/console/agent-feedback/AgentFeedbackSkeleton";
import {
  AGENT_FEEDBACK_DESCRIPTION,
  AgentFeedbackView,
} from "@/components/console/agent-feedback/AgentFeedbackView";
import { LinkSwitch } from "@/components/console/settings/LinkSwitch";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { insightsCrumbs } from "@/lib/console/crumbs";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { agentFeedbackEnabled } from "@/lib/ingest/agent-feedback/gate";
import { dbConfigured } from "@/lib/platform/db/request";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { windowOptionsForPlan } from "@/lib/readings/trace-signals/view";
import { loadAgentFeedback } from "@/lib/views/agent-feedback/load";
import { feedbackPage } from "@/lib/views/agent-feedback/model";
import {
  agentFeedbackHref,
  parseFeedbackTarget,
  parseFeedbackWindow,
} from "@/lib/views/agent-feedback/paths";

export const metadata = { title: "Agent feedback" };

const DAY_MS = 86_400_000;
const MAX_REPORTS = 100;

type Search = Record<string, string | string[] | undefined>;
type At = { projectId: string; searchParams: Promise<Search> };

/**
 * Insights › Agent feedback: what agents report about their own tools (`give_feedback` and the
 * like), read from the stored spans. 404 unless `agentFeedback` is on for the project. The window
 * and the tool live in the URL.
 */
export default function AgentFeedbackPage({
  params,
  searchParams,
}: {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<Search>;
}) {
  return (
    <Page>
      <ConsoleHeader
        title="Agent feedback"
        crumbs={insightsCrumbs()}
        description={AGENT_FEEDBACK_DESCRIPTION}
        actions={
          <Suspense fallback={<Skeleton className="h-8 w-44" />}>
            {params.then(({ projectId }) => (
              <WindowLinks projectId={projectId} searchParams={searchParams} />
            ))}
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<AgentFeedbackSkeleton />}>
          {params.then(({ projectId }) => (
            <AgentFeedbackBody projectId={projectId} searchParams={searchParams} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

/** The scope and the query, once per request: the header and the body read them. */
const readFeedbackScope = cache(async (projectId: string, searchParams: Promise<Search>) => {
  if (!(await dbConfigured())) notFound();
  const { project, organization } = await requireProjectScope(projectId);
  if (!(await agentFeedbackEnabled(project.id))) notFound();
  const search = await searchParams;
  const maxDays = getAgentHealthLimits(organization).agentHealthWindowDays;
  return {
    project,
    maxDays,
    windowDays: parseFeedbackWindow(search.days, maxDays),
    target: parseFeedbackTarget(search.tool),
  };
});

async function WindowLinks({ projectId, searchParams }: At) {
  const { project, maxDays, windowDays, target } = await readFeedbackScope(projectId, searchParams);
  const windows = windowOptionsForPlan(maxDays)
    .filter((option) => !option.locked)
    .map(({ days }) => ({
      href: agentFeedbackHref(project.id, { days, target }),
      label: `${days} days`,
      active: days === windowDays,
    }));
  return windows.length > 1 ? <LinkSwitch label="Time window" options={windows} /> : null;
}

async function AgentFeedbackBody({ projectId, searchParams }: At) {
  const { project, windowDays, target } = await readFeedbackScope(projectId, searchParams);
  const now = new Date();
  const feedback = await loadOrFallback({
    operation: "agent_feedback_page",
    distinctId: `project:${project.id}`,
    fallback: null,
    load: () =>
      loadAgentFeedback(project.id, {
        since: new Date(now.getTime() - windowDays * DAY_MS),
        until: now,
      }),
  });
  return (
    <AgentFeedbackView
      now={now.toISOString()}
      model={{
        projectId: project.id,
        windowDays,
        target,
        page: feedback && feedbackPage(feedback.items, { limit: MAX_REPORTS, target }),
        capped: feedback?.capped ?? false,
      }}
    />
  );
}
