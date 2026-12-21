import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { adaptiveRankingCrumbs } from "@/components/console/adaptive-ranking/RankingView";
import { alertsHref } from "@/lib/views/alerts/links";
import { dashboardsHref } from "@/lib/views/dashboards/links";
import {
  agentHealthCrumbs,
  alertsCrumbs,
  catalogCrumbs,
  dashboardsCrumbs,
  datasetsCrumbs,
  evalsCrumbs,
  fixesCrumbs,
  insightsCrumbs,
  intentsCrumbs,
  resolveCrumbs,
  sandboxesCrumbs,
  tasksCrumbs,
  tracesCrumbs,
} from "./crumbs";
import { consoleNav, flattenNav } from "./navigation";

const P1 = "11111111-1111-4111-8111-111111111111";
const root = `/project/${P1}`;

test("a page's crumbs follow the rail's groups, linked to each group's landing page", () => {
  assert.deepEqual(fixesCrumbs(P1), [{ label: "Improvements", href: `${root}/improvement/fixes` }]);
  assert.deepEqual(insightsCrumbs(P1), [{ label: "Insights", href: `${root}/tasks` }]);
  assert.deepEqual(intentsCrumbs(P1), [{ label: "Intents", href: `${root}/intents` }]);
  assert.deepEqual(agentHealthCrumbs(P1), [{ label: "Agent Health", href: `${root}/health` }]);
  assert.deepEqual(catalogCrumbs(P1), [{ label: "Context", href: `${root}/catalogs` }]);
  assert.deepEqual(tracesCrumbs(P1), [{ label: "Traces", href: `${root}/traces` }]);
  assert.deepEqual(dashboardsCrumbs(P1), [{ label: "Dashboards", href: dashboardsHref(P1) }]);
  assert.deepEqual(alertsCrumbs(P1), [{ label: "Alerts", href: alertsHref(P1) }]);
  assert.deepEqual(adaptiveRankingCrumbs(P1), [
    { label: "Context", href: `${root}/catalogs` },
    { label: "Tools & Skills", href: `${root}/catalogs/tools` },
    { label: "Adaptive Ranking", href: `${root}/improvement/adaptive-ranking` },
  ]);
});

test("the Improvements crumb above a fix opens that fix in the list when it is still open", () => {
  const fix = `${root}/improvement/fixes?peek=f1`;
  assert.deepEqual(fixesCrumbs(P1, fix), [{ label: "Improvements", href: fix }]);
  assert.deepEqual(fixesCrumbs(P1, null), fixesCrumbs(P1));
});

test("crumbs drawn before the page knows its project carry the same words, no link and their path", () => {
  for (const [withProject, without] of [
    [adaptiveRankingCrumbs(P1), adaptiveRankingCrumbs()],
    [fixesCrumbs(P1), fixesCrumbs()],
    [insightsCrumbs(P1), insightsCrumbs()],
    [intentsCrumbs(P1), intentsCrumbs()],
    [agentHealthCrumbs(P1), agentHealthCrumbs()],
    [catalogCrumbs(P1), catalogCrumbs()],
    [tracesCrumbs(P1), tracesCrumbs()],
    [dashboardsCrumbs(P1), dashboardsCrumbs()],
    [alertsCrumbs(P1), alertsCrumbs()],
    [evalsCrumbs(P1), evalsCrumbs()],
    [datasetsCrumbs(P1), datasetsCrumbs()],
    [sandboxesCrumbs(P1), sandboxesCrumbs()],
    [tasksCrumbs(P1), tasksCrumbs()],
  ]) {
    assert.deepEqual(
      without.map(({ label }) => label),
      withProject.map(({ label }) => label),
    );
    for (const crumb of without) assert.equal("href" in crumb, false);
    // The shell links them into the reader's project, to the same pages.
    assert.deepEqual(resolveCrumbs(without, P1), withProject);
    // Outside the shell they stay plain text.
    assert.deepEqual(
      resolveCrumbs(without, undefined),
      withProject.map(({ label }) => ({ label })),
    );
  }
});

test("a crumb that already links keeps its link", () => {
  assert.deepEqual(resolveCrumbs([{ label: "Fix", href: "/x" }], P1), [
    { label: "Fix", href: "/x" },
  ]);
});

test("a crumb whose words are data keeps its label, a Suspense of its own", () => {
  const label = createElement("span", null, "Eval");
  assert.deepEqual(resolveCrumbs([...evalsCrumbs(), { label }], P1), [
    { label: "Evals", href: `${root}/evals` },
    { label },
  ]);
});

test("the project id is encoded in a crumb's link", () => {
  assert.equal(catalogCrumbs("a b/c")[0]?.href, "/project/a%20b%2Fc/catalogs");
});

test("every crumb lands on a page the rail lists, under the same name", () => {
  const items = flattenNav(consoleNav({ projectId: P1, additions: [] }));
  // A group and its first child share a path (Intents, All intents): the crumb names the group.
  const byHref = new Map<string, string>();
  for (const item of items) if (!byHref.has(item.href)) byHref.set(item.href, item.label);
  for (const crumb of [
    ...fixesCrumbs(P1),
    ...intentsCrumbs(P1),
    ...agentHealthCrumbs(P1),
    ...catalogCrumbs(P1),
    ...tracesCrumbs(P1),
  ]) {
    assert.equal(byHref.get(crumb.href ?? ""), crumb.label, `${crumb.label} is a rail item`);
  }
});
