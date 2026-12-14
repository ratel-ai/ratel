import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { createElement, type ReactElement, type ReactNode, Suspense } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as alertPage from "@/app/(console)/project/[projectId]/alerts/[ruleId]/page";
import * as newAlertPage from "@/app/(console)/project/[projectId]/alerts/new/page";
import * as alertsPage from "@/app/(console)/project/[projectId]/alerts/page";
import * as mismatchesPage from "@/app/(console)/project/[projectId]/calibration/[name]/mismatches/page";
import * as calibrationPage from "@/app/(console)/project/[projectId]/calibration/[name]/page";
import * as selectionPage from "@/app/(console)/project/[projectId]/calibration/[name]/selection/[selectionId]/page";
import * as dashboardPage from "@/app/(console)/project/[projectId]/dashboards/[dashboardId]/page";
import * as dashboardsPage from "@/app/(console)/project/[projectId]/dashboards/page";
import * as templatesPage from "@/app/(console)/project/[projectId]/dashboards/templates/page";
import * as explorePage from "@/app/(console)/project/[projectId]/explore/page";
import * as hallucinationsPage from "@/app/(console)/project/[projectId]/health/hallucinations/page";
import * as healthPage from "@/app/(console)/project/[projectId]/health/page";
import * as taskSessionPage from "@/app/(console)/project/[projectId]/health/tasks/sessions/[sessionId]/page";
import * as insightsPage from "@/app/(console)/project/[projectId]/insights/page";
import * as flowsPage from "@/app/(console)/project/[projectId]/intents/flows/page";
import * as mapPage from "@/app/(console)/project/[projectId]/intents/map/page";
import * as intentsPage from "@/app/(console)/project/[projectId]/intents/page";
import * as qualityDescriptionsPage from "@/app/(console)/project/[projectId]/quality/descriptions/page";
import * as qualityExperimentsPage from "@/app/(console)/project/[projectId]/quality/experiments/page";
import * as qualityPage from "@/app/(console)/project/[projectId]/quality/page";
import * as selfCorrectionsPage from "@/app/(console)/project/[projectId]/self-corrections/page";
import * as tracesLogsPage from "@/app/(console)/project/[projectId]/traces/(tabs)/logs/page";
import * as tracesPage from "@/app/(console)/project/[projectId]/traces/(tabs)/page";
import * as tracesSpansPage from "@/app/(console)/project/[projectId]/traces/(tabs)/spans/page";
import * as tracesTurnsPage from "@/app/(console)/project/[projectId]/traces/(tabs)/turns/page";
import * as tracePage from "@/app/(console)/project/[projectId]/traces/[traceId]/page";
import * as comparePage from "@/app/(console)/project/[projectId]/traces/compare/page";
import * as sentimentPage from "@/app/(console)/project/[projectId]/traces/sentiment/page";
import * as turnPage from "@/app/(console)/project/[projectId]/traces/turns/[turnId]/page";
import {
  AlertSkeleton,
  AlertsListSkeleton,
  NewAlertSkeleton,
} from "@/components/console/alerts/AlertsSkeletons";
import {
  CalibrationDetailSkeleton,
  MismatchesSkeleton,
  SelectionSkeleton,
} from "@/components/console/calibration/CalibrationSkeletons";
import {
  DashboardSkeleton,
  DashboardsListSkeleton,
  TemplatesSkeleton,
} from "@/components/console/dashboards/DashboardsSkeletons";
import { ExploreSkeleton } from "@/components/console/explore/ExploreSkeleton";
import { HallucinationsSkeleton } from "@/components/console/hallucinations/HallucinationsSkeleton";
import { SummarySkeleton } from "@/components/console/health/v2/SummarySkeleton";
import { InsightsSkeleton } from "@/components/console/insights/InsightsSkeleton";
import { IntentsSkeleton } from "@/components/console/intents/IntentsSkeleton";
import { QualitySkeleton } from "@/components/console/quality/QualitySkeleton";
import { SelfCorrectionsSkeleton } from "@/components/console/self-corrections/SelfCorrectionsSkeleton";
import { SentimentSkeleton } from "@/components/console/sentiment/SentimentSkeleton";
import { SessionSkeleton } from "@/components/console/tasks/TasksSkeleton";
import { TraceCompareSkeleton } from "@/components/console/traces/compare/TraceCompareSkeleton";
import {
  ListSkeleton,
  RunsSkeleton,
  TraceSkeleton,
  TurnSkeleton,
} from "@/components/console/traces/TracesSkeletons";

/**
 * L5, the observe side of the console: each page draws its own header at once. The page is
 * synchronous and renders its skeleton (the page's real header, a placeholder only where data
 * decides the words) as the fallback of a Suspense around everything it reads, so the prefetched
 * App Shell carries it and a click shows it before any read. No `loading.tsx` stands in.
 */

type Page = { default: (props: never) => ReactNode };

const never = new Promise<never>(() => {});
const props = { params: never, searchParams: never } as never;

const PAGES: readonly [string, Page, (props: never) => ReactNode][] = [
  ["All Insights", insightsPage, InsightsSkeleton],
  ["Traces, Sessions", tracesPage, RunsSkeleton],
  ["Traces, Turns", tracesTurnsPage, RunsSkeleton],
  ["Traces, Spans", tracesSpansPage, ListSkeleton],
  ["Traces, Logs", tracesLogsPage, ListSkeleton],
  ["Trace", tracePage, TraceSkeleton],
  ["Compare traces", comparePage, TraceCompareSkeleton],
  ["Sentiment analysis", sentimentPage, SentimentSkeleton],
  ["Turn", turnPage, TurnSkeleton],
  ["Calibration", calibrationPage, CalibrationDetailSkeleton],
  ["Calibration mismatches", mismatchesPage, MismatchesSkeleton],
  ["Selection inspector", selectionPage, SelectionSkeleton],
  ["Quality, Misses", qualityPage, QualitySkeleton],
  ["Quality, Experiments", qualityExperimentsPage, QualitySkeleton],
  ["Quality, Descriptions", qualityDescriptionsPage, QualitySkeleton],
  ["Agent health", healthPage, SummarySkeleton],
  ["Hallucinations", hallucinationsPage, HallucinationsSkeleton],
  ["Task session", taskSessionPage, SessionSkeleton],
  ["All intents", intentsPage, IntentsSkeleton],
  ["Flows", flowsPage, IntentsSkeleton],
  ["Map", mapPage, IntentsSkeleton],
  ["Self-corrections", selfCorrectionsPage, SelfCorrectionsSkeleton],
  ["Explore", explorePage, ExploreSkeleton],
  ["Dashboards", dashboardsPage, DashboardsListSkeleton],
  ["Dashboard", dashboardPage, DashboardSkeleton],
  ["Dashboard templates", templatesPage, TemplatesSkeleton],
  ["Alerts", alertsPage, AlertsListSkeleton],
  ["Alert", alertPage, AlertSkeleton],
  ["New alert", newAlertPage, NewAlertSkeleton],
];

/** The skeleton a fallback draws: itself, or the one inside a fragment beside a status line. */
function skeletonOf(fallback: ReactElement): unknown {
  if (typeof fallback.type !== "symbol") return fallback.type;
  const children = [(fallback.props as { children?: ReactNode }).children].flat() as ReactElement[];
  return children.find((child) => typeof child?.type === "function")?.type;
}

for (const [name, page, Skeleton] of PAGES) {
  test(`${name} renders its own skeleton before any read`, () => {
    assert.equal("instant" in page, false, "validated, not opted out of Cache Components");
    // Synchronous: params that never resolve still give the boundary and its fallback.
    const tree = page.default(props) as ReactElement<{ fallback: ReactElement }>;
    assert.equal(tree.type, Suspense);
    assert.equal(skeletonOf(tree.props.fallback), Skeleton);
  });
}

/** The h1 a skeleton draws, tags stripped, and whether a crumb is plain text before it. */
function title(element: ReactElement): string {
  const html = renderToStaticMarkup(element);
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? "";
  return h1.replace(/<[^>]+>/g, "").trim();
}

test("the new skeletons draw their page's real title, a placeholder where it is data", () => {
  assert.equal(title(createElement(ExploreSkeleton)), "Explore");
  assert.equal(title(createElement(DashboardsListSkeleton)), "Dashboards");
  assert.equal(title(createElement(TemplatesSkeleton)), "Templates");
  assert.equal(title(createElement(AlertsListSkeleton)), "Alerts");
  assert.equal(title(createElement(NewAlertSkeleton)), "New alert");
  // A dashboard's, an alert's and a turn's names are data: the h1 holds a placeholder.
  for (const Skeleton of [DashboardSkeleton, AlertSkeleton, TurnSkeleton]) {
    const html = renderToStaticMarkup(createElement(Skeleton));
    assert.match(html, /<h1[^>]*>[\s\S]*animate-pulse[\s\S]*<\/h1>/);
  }
  assert.match(renderToStaticMarkup(createElement(DashboardSkeleton)), />Dashboards</);
  assert.match(renderToStaticMarkup(createElement(AlertSkeleton)), />Alerts</);
  assert.match(renderToStaticMarkup(createElement(TurnSkeleton)), /Traces · Turn/);
});

const PROJECT = import.meta.dirname;
const OBSERVE = [
  "traces",
  "calibration",
  "quality",
  "health",
  "intents",
  "self-corrections",
  "runtime-events",
  "explore",
  "insights",
  "dashboards",
  "alerts",
];

test("no loading.tsx is left in the observe pages", () => {
  const left = OBSERVE.map((folder) => join(PROJECT, folder))
    .filter(existsSync)
    .flatMap((folder) =>
      readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name === "loading.tsx")
        .map((entry) => relative(PROJECT, join(entry.parentPath, entry.name))),
    );
  assert.deepEqual(left, []);
});
