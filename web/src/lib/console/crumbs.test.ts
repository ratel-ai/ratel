import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { adaptiveRankingCrumbs } from "@/components/console/adaptive-ranking/RankingView";
import { alertsHref } from "@/lib/views/alerts/links";
import { dashboardsHref } from "@/lib/views/dashboards/links";
import {
  agentHealthCrumbs,
  agentsCrumbs,
  alertsCrumbs,
  catalogCrumbs,
  dashboardsCrumbs,
  datasetsCrumbs,
  evalsCrumbs,
  fixesCrumbs,
  insightsCrumbs,
  intentsCrumbs,
  mcpServersCrumbs,
  resolveCrumbs,
  sandboxesCrumbs,
  tasksCrumbs,
  traceListCrumbs,
  tracesCrumbs,
  workflowsCrumbs,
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
  assert.deepEqual(fixesCrumbs(P1, undefined), fixesCrumbs(P1), "a fix no longer open");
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

test("a crumb back to a list carries the address's query, without the page's own keys", () => {
  const [crumb] = traceListCrumbs();
  assert.equal(crumb?.label, "Traces");
  assert.deepEqual(
    resolveCrumbs(traceListCrumbs(), P1, "?range=7d&span=s1&tab=details&status=failed"),
    [{ label: "Traces", href: `/project/${P1}/traces/turns?range=7d&status=failed` }],
  );
  assert.deepEqual(resolveCrumbs(traceListCrumbs(), P1, "?span=s1&peek=t1&compare=t2&project=x"), [
    { label: "Traces", href: `/project/${P1}/traces/turns` },
  ]);
  assert.deepEqual(resolveCrumbs(traceListCrumbs(), P1), [
    { label: "Traces", href: `/project/${P1}/traces/turns` },
  ]);
  assert.deepEqual(resolveCrumbs(traceListCrumbs(), undefined, "?range=7d"), [{ label: "Traces" }]);
  // An agent, a workflow or an MCP server: back to its list on the same window and environment.
  const window = "?range=custom&from=2026-01-01&to=2026-01-07&facetEnvironment=prod";
  assert.deepEqual(resolveCrumbs(agentsCrumbs(), P1, window), [
    { label: "Agents", href: `/project/${P1}/agents${window}` },
  ]);
  assert.deepEqual(resolveCrumbs(workflowsCrumbs(), P1, window), [
    { label: "Workflows", href: `/project/${P1}/workflows${window}` },
  ]);
  assert.deepEqual(resolveCrumbs(mcpServersCrumbs(), P1, `${window}&role=client`), [
    { label: "MCP servers", href: `/project/${P1}/mcp${window}` },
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
