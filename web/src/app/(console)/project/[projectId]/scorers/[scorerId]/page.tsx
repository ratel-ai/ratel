import { Page, PageBody } from "@ratel/design-system/page-header";
import { Skeleton, TextPlaceholder } from "@ratel/design-system/states";
import { Suspense } from "react";
import { ScorerDetail, ScorerHeaderActions } from "@/components/console/scorers/ScorerDetail";
import { ScorerPickerProvider } from "@/components/console/scorers/ScorerPickerProvider";
import { ScorerSkeleton } from "@/components/console/scorers/ScorerSkeleton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { DatabaseUnavailableNotice } from "@/components/console/shell/DatabaseUnavailable";
import { scorersCrumbs } from "@/lib/console/crumbs";
import { listDashboards } from "@/lib/views/dashboards/store";
import { loadScorerPicker } from "@/lib/views/scorers/picker";
import { latestScores, scorerTrend } from "@/lib/views/scorers/store";
import { readScorer } from "../reads";

export const metadata = { title: "Scorer" };

const DAY_MS = 86_400_000;
const TREND_DAYS = 14;
const LATEST = 50;

type ScorerPageProps = {
  params: Promise<{ projectId: string; scorerId: string }>;
};

type ScorerIds = { projectId: string; scorerId: string };

/**
 * One scorer: how it goes over 14 days, and its latest results. Old links to a scorer land here; it is edited in a Panel.
 *
 * Synchronous: the header (the crumb to Scorers at once, the scorer's name, summary and actions
 * each in a small Suspense) and the body in its own, so a click shows the header before any read.
 */
export default function ScorerPage({ params }: ScorerPageProps) {
  return (
    <Page>
      <ConsoleHeader
        crumbs={scorersCrumbs()}
        title={
          <Suspense fallback={<TextPlaceholder className="w-56" />}>
            {params.then((ids) => (
              <ScorerName {...ids} />
            ))}
          </Suspense>
        }
        description={
          <Suspense fallback={<TextPlaceholder className="w-80" />}>
            {params.then((ids) => (
              <ScorerSummary {...ids} />
            ))}
          </Suspense>
        }
        actions={
          <Suspense fallback={<Skeleton className="h-7 w-24" />}>
            {params.then((ids) => (
              <ScorerActions {...ids} />
            ))}
          </Suspense>
        }
      />
      <PageBody wide>
        <Suspense fallback={<ScorerSkeleton />}>
          {params.then((ids) => (
            <ScorerBody {...ids} />
          ))}
        </Suspense>
      </PageBody>
    </Page>
  );
}

async function ScorerName({ projectId, scorerId }: ScorerIds) {
  const read = await readScorer(projectId, scorerId);
  return read ? read.item.name : "Scorer";
}

async function ScorerSummary({ projectId, scorerId }: ScorerIds) {
  const read = await readScorer(projectId, scorerId);
  return read ? read.item.summary : null;
}

/** On, Add to dashboard, Edit and Delete; Edit's Panel picks from the project's scorers. */
async function ScorerActions({ projectId, scorerId }: ScorerIds) {
  const read = await readScorer(projectId, scorerId);
  if (!read) return null;
  const [dashboards, picker] = await Promise.all([
    listDashboards(read.projectId),
    loadScorerPicker(read.projectId, read.now),
  ]);
  return (
    <ScorerPickerProvider projectId={read.projectId} data={picker}>
      <ScorerHeaderActions
        projectId={read.projectId}
        dashboards={dashboards.map(({ id, name }) => ({ id, name }))}
        scorer={read.item}
      />
    </ScorerPickerProvider>
  );
}

async function ScorerBody({ projectId: rawProjectId, scorerId }: ScorerIds) {
  const read = await readScorer(rawProjectId, scorerId);
  if (!read)
    return (
      <DatabaseUnavailableNotice>
        Scorers need a database. Set DATABASE_URL to connect one.
      </DatabaseUnavailableNotice>
    );
  const { projectId, scorer, item, now } = read;
  const days = Array.from({ length: TREND_DAYS }, (_, index) =>
    new Date(now.getTime() - (TREND_DAYS - 1 - index) * DAY_MS).toISOString().slice(0, 10),
  );
  const [trend, latest] = await Promise.all([
    scorerTrend(projectId, scorer.id, new Date(`${days[0]}T00:00:00Z`)),
    latestScores(projectId, scorer.id, LATEST),
  ]);
  const byDay = new Map(trend.map((row) => [row.day, row]));
  return (
    <ScorerDetail
      projectId={projectId}
      scorer={item}
      trend={days.map((day) => {
        const row = byDay.get(day);
        return {
          day,
          scored: row?.scored ?? 0,
          value: row ? (item.verdict ? row.passRate : row.average) : null,
        };
      })}
      latest={latest.map((row) => ({
        ...row,
        traceStartedAt: row.traceStartedAt.toISOString(),
        scoredAt: row.scoredAt.toISOString(),
      }))}
      now={now.toISOString()}
    />
  );
}
