import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { Page as PageFrame } from "@ratel/design-system/page-header";
import { createElement, type ReactElement, type ReactNode, Suspense } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as sentimentPage from "@/app/(console)/(sentiment-gate)/project/[projectId]/traces/sentiment/page";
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
import * as sessionIssuesPage from "@/app/(console)/project/[projectId]/health/session-issues/page";
import * as issueSessionPage from "@/app/(console)/project/[projectId]/health/session-issues/sessions/[sessionId]/page";
import * as taskSessionPage from "@/app/(console)/project/[projectId]/health/tasks/sessions/[sessionId]/page";
import * as rankingGraphPage from "@/app/(console)/project/[projectId]/improvement/adaptive-ranking/[graphKey]/page";
import * as rankingPage from "@/app/(console)/project/[projectId]/improvement/adaptive-ranking/page";
import * as fixEvalPage from "@/app/(console)/project/[projectId]/improvement/fixes/[fixId]/eval/page";
import * as fixesPage from "@/app/(console)/project/[projectId]/improvement/fixes/page";
import * as improvementPage from "@/app/(console)/project/[projectId]/improvement/page";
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
import * as turnPage from "@/app/(console)/project/[projectId]/traces/turns/[turnId]/page";
import { RankingSkeleton } from "@/components/console/adaptive-ranking/RankingSkeleton";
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
import { DetailHeader } from "@/components/console/calibration/DetailHeader";
import {
  DashboardSkeleton,
  DashboardsListSkeleton,
  TemplatesSkeleton,
} from "@/components/console/dashboards/DashboardsSkeletons";
import { FixEvalSkeleton } from "@/components/console/eval-gate/EvalGateSkeleton";
import { ExploreSkeleton } from "@/components/console/explore/ExploreSkeleton";
import { FixesSkeleton } from "@/components/console/fixes/FixesSkeleton";
import { HallucinationsSkeleton } from "@/components/console/hallucinations/HallucinationsSkeleton";
import { SummarySkeleton } from "@/components/console/health/v2/SummarySkeleton";
import { IntentsSkeleton } from "@/components/console/intents/IntentsSkeleton";
import { QualitySkeleton } from "@/components/console/quality/QualitySkeleton";
import { SelfCorrectionsSkeleton } from "@/components/console/self-corrections/SelfCorrectionsSkeleton";
import { SentimentSkeleton } from "@/components/console/sentiment/SentimentSkeleton";
import { SessionIssuesSkeleton } from "@/components/console/session-issues/SessionIssuesSkeleton";
import { ConsoleHeader } from "@/components/console/shell/ConsoleHeader";
import { SessionSkeleton } from "@/components/console/tasks/TasksSkeleton";
import { TraceCompareSkeleton } from "@/components/console/traces/compare/TraceCompareSkeleton";
import { TraceCompareHeader } from "@/components/console/traces/compare/TraceCompareView";
import {
  ListSkeleton,
  RunsSkeleton,
  TraceSkeleton,
  TurnSkeleton,
} from "@/components/console/traces/TracesSkeletons";
import { TurnHeader } from "@/components/console/traces/TurnDetailView";

/**
 * L5, the observe side of the console: each page draws its own header at once. The page is
 * synchronous and draws its header itself (`ConsoleHeader`), outside its Suspense boundaries, so
 * the prefetched App Shell carries it and a click shows it before any read; the skeletons draw
 * only the body. No `loading.tsx` stands in.
 *
 * `PAGES` still draw their header inside their skeleton (the rule before): each one moves to
 * `HEADER_PAGES` as its area is converted, until `PAGES` is empty.
 */

type Page = { default: (props: never) => ReactNode };

const never = new Promise<never>(() => {});
const props = { params: never, searchParams: never } as never;

const PAGES: readonly [string, Page, (props: never) => ReactNode][] = [
  ["All intents", intentsPage, IntentsSkeleton],
  ["Flows", flowsPage, IntentsSkeleton],
  ["Map", mapPage, IntentsSkeleton],
  ["Dashboards", dashboardsPage, DashboardsListSkeleton],
  ["Dashboard", dashboardPage, DashboardSkeleton],
  ["Dashboard templates", templatesPage, TemplatesSkeleton],
];

/** Pages that draw their header themselves, outside their Suspense: each with its body skeleton. */
const HEADER_PAGES: readonly [string, Page, (props: never) => ReactNode][] = [
  ["Quality, Misses", qualityPage, QualitySkeleton],
  ["Quality, Experiments", qualityExperimentsPage, QualitySkeleton],
  ["Quality, Descriptions", qualityDescriptionsPage, QualitySkeleton],
  ["Improvements (to Fixes)", improvementPage, FixesSkeleton],
  ["Fixes", fixesPage, FixesSkeleton],
  ["Fix eval gate", fixEvalPage, FixEvalSkeleton],
  ["Adaptive ranking", rankingPage, RankingSkeleton],
  ["Intent graph", rankingGraphPage, RankingSkeleton],
  ["Alerts", alertsPage, AlertsListSkeleton],
  ["Alert", alertPage, AlertSkeleton],
  ["New alert", newAlertPage, NewAlertSkeleton],
  ["Self-corrections", selfCorrectionsPage, SelfCorrectionsSkeleton],
  ["Agent health", healthPage, SummarySkeleton],
  ["Hallucinations", hallucinationsPage, HallucinationsSkeleton],
  ["Task session", taskSessionPage, SessionSkeleton],
  ["Session issues", sessionIssuesPage, SessionIssuesSkeleton],
  ["Issue session", issueSessionPage, SessionSkeleton],
  ["Traces, Sessions", tracesPage, RunsSkeleton],
  ["Traces, Turns", tracesTurnsPage, RunsSkeleton],
  ["Traces, Spans", tracesSpansPage, ListSkeleton],
  ["Traces, Logs", tracesLogsPage, ListSkeleton],
  ["Trace", tracePage, TraceSkeleton],
  ["Sentiment analysis", sentimentPage, SentimentSkeleton],
  ["Explore", explorePage, ExploreSkeleton],
];

/**
 * Pages whose header is still their area's older one (an eyebrow and a display title, not
 * `ConsoleHeader`): each draws it outside its Suspense all the same, its body skeleton inside.
 */
const OWN_HEADER_PAGES: readonly [
  string,
  Page,
  (props: never) => ReactNode,
  (props: never) => ReactNode,
][] = [
  ["Compare traces", comparePage, TraceCompareHeader, TraceCompareSkeleton],
  ["Turn", turnPage, TurnHeader, TurnSkeleton],
];

/**
 * Pages that draw the older detail header (`DetailHeader`: back link, eyebrow, title) themselves,
 * outside their Suspense, in their own frame rather than `Page`: each with its body skeleton.
 */
const DETAIL_HEADER_PAGES: readonly [string, Page, (props: never) => ReactNode][] = [
  ["Calibration", calibrationPage, CalibrationDetailSkeleton],
  ["Calibration mismatches", mismatchesPage, MismatchesSkeleton],
  ["Selection inspector", selectionPage, SelectionSkeleton],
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

/** The elements a tree holds, outside any Suspense, and the Suspense boundaries it places. */
function walk(node: ReactNode, out: { outside: ReactElement[]; boundaries: ReactElement[] }) {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out);
    return out;
  }
  if (!node || typeof node !== "object" || !("type" in node)) return out;
  const element = node as ReactElement<{ children?: ReactNode }>;
  if (element.type === Suspense) {
    out.boundaries.push(element);
    return out;
  }
  out.outside.push(element);
  walk(element.props.children, out);
  return out;
}

for (const [name, page, Skeleton] of HEADER_PAGES) {
  test(`${name} draws its header outside its Suspense, its body skeleton inside`, () => {
    assert.equal("instant" in page, false, "validated, not opted out of Cache Components");
    // Synchronous: params that never resolve still give the header and the boundaries.
    const tree = page.default(props) as ReactElement;
    assert.equal(tree.type, PageFrame);
    const { outside, boundaries } = walk(tree, { outside: [], boundaries: [] });
    assert.ok(
      outside.some((element) => element.type === ConsoleHeader),
      "the header is the page's, outside any Suspense",
    );
    const fallbacks = boundaries.map(
      (boundary) => (boundary.props as { fallback: ReactElement }).fallback,
    );
    assert.ok(
      fallbacks.some((fallback) => skeletonOf(fallback) === Skeleton),
      "the body's skeleton",
    );
    const html = renderToStaticMarkup(createElement(Skeleton as () => ReactNode));
    assert.doesNotMatch(html, /<h1|<header/, "a body skeleton draws no header");
  });
}

for (const [name, page, Header, Skeleton] of OWN_HEADER_PAGES) {
  test(`${name} draws its own header outside its Suspense, its body skeleton inside`, () => {
    assert.equal("instant" in page, false, "validated, not opted out of Cache Components");
    const tree = page.default(props) as ReactElement;
    const { outside, boundaries } = walk(tree, { outside: [], boundaries: [] });
    assert.ok(
      outside.some((element) => element.type === Header),
      "the header is the page's, outside any Suspense",
    );
    const fallbacks = boundaries.map(
      (boundary) => (boundary.props as { fallback: ReactElement }).fallback,
    );
    assert.ok(
      fallbacks.some((fallback) => skeletonOf(fallback) === Skeleton),
      "the body's skeleton",
    );
    const html = renderToStaticMarkup(createElement(Skeleton as () => ReactNode));
    assert.doesNotMatch(html, /<h1|<header/, "a body skeleton draws no header");
  });
}

for (const [name, page, Skeleton] of DETAIL_HEADER_PAGES) {
  test(`${name} draws its detail header outside its Suspense, its body skeleton inside`, () => {
    assert.equal("instant" in page, false, "validated, not opted out of Cache Components");
    const tree = page.default(props) as ReactElement;
    assert.notEqual(tree.type, Suspense, "the page's frame, not a boundary");
    const { outside, boundaries } = walk(tree, { outside: [], boundaries: [] });
    assert.ok(
      outside.some((element) => element.type === DetailHeader),
      "the header is the page's, outside any Suspense",
    );
    const fallbacks = boundaries.map(
      (boundary) => (boundary.props as { fallback: ReactElement }).fallback,
    );
    assert.ok(
      fallbacks.some((fallback) => skeletonOf(fallback) === Skeleton),
      "the body's skeleton",
    );
    const html = renderToStaticMarkup(createElement(Skeleton as () => ReactNode));
    assert.doesNotMatch(html, /<h1|<header|←/, "a body skeleton draws no header, no back link");
  });
}

/** The h1 a skeleton draws, tags stripped, and whether a crumb is plain text before it. */
function title(element: ReactElement): string {
  const html = renderToStaticMarkup(element);
  const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)?.[1] ?? "";
  return h1.replace(/<[^>]+>/g, "").trim();
}

test("the new skeletons draw their page's real title, a placeholder where it is data", () => {
  assert.equal(title(createElement(DashboardsListSkeleton)), "Dashboards");
  assert.equal(title(createElement(TemplatesSkeleton)), "Templates");
  // A dashboard's name is data: the h1 holds a placeholder.
  const html = renderToStaticMarkup(createElement(DashboardSkeleton));
  assert.match(html, /<h1[^>]*>[\s\S]*animate-pulse[\s\S]*<\/h1>/);
  assert.match(renderToStaticMarkup(createElement(DashboardSkeleton)), />Dashboards</);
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
