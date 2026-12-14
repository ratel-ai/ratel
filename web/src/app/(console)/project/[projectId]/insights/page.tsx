import { Page, PageBody, PageHeader } from "@ratel/design-system/page-header";
import Link from "next/link";
import { Suspense } from "react";
import { EntityListSkeleton } from "@/components/console/agents/AgentsSkeletons";
import { DatabaseUnavailable } from "@/components/console/shell/DatabaseUnavailable";
import { projectRoot } from "@/lib/console/navigation";
import { requireProjectScope } from "@/lib/console/scope/project-scope";
import { dbConfigured } from "@/lib/platform/db/request";
import { getAgentHealthLimits } from "@/lib/platform/entitlements";
import { loadOrFallback } from "@/lib/platform/resilient-read";
import { hallucinationDetectionEnabled } from "@/lib/readings/trace-signals/hallucinations/gate";
import { sentimentAnalysisEnabled } from "@/lib/readings/trace-signals/outcomes/gate";
import { projectProfileFor } from "@/lib/readings/trace-signals/profile-store";
import { parseWindowDays } from "@/lib/readings/trace-signals/view";
import { loadHallucinationRateCard } from "@/lib/views/health/hallucinations/rate-card";
import { loadSelfCorrectionsCard } from "@/lib/views/health/self-corrections/card";
import { loadSentimentPage } from "@/lib/views/traces/sentiment/page-load";
import { parseSentimentQuery } from "@/lib/views/traces/sentiment/page-paths";

export const metadata = { title: "All Insights" };
type Props = {
  params: Promise<{ projectId: string }>;
  searchParams: Promise<{ days?: string | string[] }>;
};
export default function InsightsPage(props: Props) {
  return (
    <Suspense fallback={<EntityListSkeleton title={metadata.title} />}>
      <Insights {...props} />
    </Suspense>
  );
}
async function Insights({ params, searchParams }: Props) {
  if (!(await dbConfigured()))
    return (
      <DatabaseUnavailable title={metadata.title}>
        Insights appear once setup finishes.
      </DatabaseUnavailable>
    );
  const { project, organization } = await requireProjectScope((await params).projectId);
  const projectId = project.id;
  const windowDays = parseWindowDays(
    (await searchParams).days,
    getAgentHealthLimits(organization).agentHealthWindowDays,
  );
  const root = projectRoot(projectId);
  const distinctId = `project:${projectId}`;
  const [corrections, hallucinations, sentiment] = await Promise.all([
    loadOrFallback({
      operation: "self_corrections_card",
      distinctId,
      fallback: null,
      load: async () =>
        loadSelfCorrectionsCard(
          projectId,
          windowDays,
          undefined,
          await projectProfileFor(projectId),
        ),
    }),
    hallucinationDetectionEnabled(organization).then((on) =>
      on
        ? loadOrFallback({
            operation: "agent_health_hallucination_rate",
            distinctId,
            fallback: null,
            load: () => loadHallucinationRateCard(projectId, windowDays),
          })
        : undefined,
    ),
    sentimentAnalysisEnabled(organization).then((on) =>
      on
        ? loadOrFallback({
            operation: "sentiment_page",
            distinctId,
            fallback: null,
            load: () =>
              loadSentimentPage({
                projectId,
                windowDays,
                query: parseSentimentQuery({}),
                now: new Date(),
              }),
          })
        : undefined,
    ),
  ]);
  const satisfaction = sentiment?.overview.satisfaction;
  return (
    <Page>
      <PageHeader title="All Insights" description={`Last ${windowDays} days`} />
      <PageBody>
        <div className="divide-y divide-line rounded-lg border border-line">
          <Insight
            title="Self-corrections"
            href={`${root}/self-corrections?days=${windowDays}`}
            summary={
              !corrections || corrections.state === "unavailable"
                ? null
                : corrections.state === "ready"
                  ? `${corrections.events} corrections across ${corrections.turns} turns`
                  : "No reading yet"
            }
          />
          {hallucinations !== undefined ? (
            <Insight
              title="Hallucinations"
              href={`${root}/health/hallucinations?days=${windowDays}`}
              summary={
                !hallucinations
                  ? null
                  : hallucinations.rate === null
                    ? "No reading yet"
                    : `${hallucinations.turnsAffected} of ${hallucinations.turns} turns affected · ${hallucinations.occurrences} findings`
              }
            />
          ) : null}
          {sentiment !== undefined ? (
            <Insight
              title="Sentiment"
              href={`${root}/traces/sentiment?days=${windowDays}`}
              summary={
                !sentiment || sentiment.state === "unavailable"
                  ? null
                  : satisfaction?.answers
                    ? `${satisfaction.satisfied} of ${satisfaction.answers} responses showed satisfaction`
                    : "No satisfaction data yet"
              }
            />
          ) : null}
        </div>
      </PageBody>
    </Page>
  );
}
function Insight({
  title,
  href,
  summary,
}: {
  title: string;
  href: string;
  summary: string | null;
}) {
  return (
    <Link
      href={href}
      className="flex flex-wrap items-center justify-between gap-2 p-4 text-ui hover:bg-hover"
    >
      <span className="font-medium">{title}</span>
      <span className="text-fg-muted">{summary ?? "Could not load this report"} →</span>
    </Link>
  );
}
