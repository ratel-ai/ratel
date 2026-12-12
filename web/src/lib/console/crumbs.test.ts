import assert from "node:assert/strict";
import { test } from "node:test";
import { alertsHref } from "@/lib/views/alerts/links";
import { dashboardsHref } from "@/lib/views/dashboards/links";
import {
  agentHealthCrumbs,
  agentsCrumbs,
  alertsCrumbs,
  catalogCrumbs,
  dashboardsCrumbs,
  fixesCrumbs,
  fixesParentCrumbs,
  improvementsCrumbs,
  intentsCrumbs,
  searchQualityParentCrumbs,
  sentimentCrumbs,
  shippedCrumbs,
  tracesCrumbs,
} from "./crumbs";
import { consoleNav, flattenNav } from "./navigation";

const P1 = "11111111-1111-4111-8111-111111111111";
const root = `/project/${P1}`;

test("a page's crumbs follow the rail's groups, linked to each group's landing page", () => {
  assert.deepEqual(improvementsCrumbs(P1), [
    { label: "Improvements", href: `${root}/improvement` },
  ]);
  assert.deepEqual(fixesCrumbs(P1), [
    { label: "Improvements", href: `${root}/improvement` },
    { label: "Fixes", href: `${root}/improvement/fixes` },
  ]);
  assert.deepEqual(intentsCrumbs(P1), [{ label: "Intents", href: `${root}/intents` }]);
  assert.deepEqual(agentHealthCrumbs(P1), [{ label: "Agent health", href: `${root}/health` }]);
  assert.deepEqual(catalogCrumbs(P1), [{ label: "Catalog", href: `${root}/catalogs` }]);
  assert.deepEqual(tracesCrumbs(P1), [{ label: "Traces", href: `${root}/traces` }]);
  assert.deepEqual(dashboardsCrumbs(P1), [{ label: "Dashboards", href: dashboardsHref(P1) }]);
  assert.deepEqual(alertsCrumbs(P1), [{ label: "Alerts", href: alertsHref(P1) }]);
});

test("a skeleton's crumbs, without a project, carry the same words and no link", () => {
  for (const [withProject, without] of [
    [improvementsCrumbs(P1), improvementsCrumbs()],
    [fixesCrumbs(P1), fixesCrumbs()],
    [intentsCrumbs(P1), intentsCrumbs()],
    [agentHealthCrumbs(P1), agentHealthCrumbs()],
    [catalogCrumbs(P1), catalogCrumbs()],
    [tracesCrumbs(P1), tracesCrumbs()],
    [dashboardsCrumbs(P1), dashboardsCrumbs()],
    [alertsCrumbs(P1), alertsCrumbs()],
  ]) {
    assert.deepEqual(
      without,
      withProject.map(({ label }) => ({ label })),
    );
    for (const crumb of without) assert.equal("href" in crumb, false);
  }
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

test("revamp: each moved page names its new parent, and keeps its old one with the flag off", () => {
  const fixes = { label: "Fixes", href: `${root}/improvement/fixes` };
  const catalog = { label: "Catalog", href: `${root}/catalogs` };
  const improvements = { label: "Improvements", href: `${root}/improvement` };
  assert.deepEqual(fixesParentCrumbs(P1, true), []);
  assert.deepEqual(fixesParentCrumbs(P1, false), [improvements]);
  assert.deepEqual(fixesCrumbs(P1, true), [fixes]);
  assert.deepEqual(shippedCrumbs(P1, true), [fixes]);
  assert.deepEqual(shippedCrumbs(P1, false), []);
  assert.deepEqual(searchQualityParentCrumbs(P1, true), [catalog]);
  assert.deepEqual(searchQualityParentCrumbs(P1, false), [improvements]);
  assert.deepEqual(sentimentCrumbs(P1, true), [{ label: "Agent health", href: `${root}/health` }]);
  assert.deepEqual(sentimentCrumbs(P1, false), [{ label: "Traces", href: `${root}/traces` }]);
  assert.deepEqual(agentsCrumbs(P1, true), [{ label: "Agents", href: `${root}/agents` }]);
  assert.deepEqual(agentsCrumbs(P1, false), []);
});

test("revamp: every crumb lands on a page the revamped rail lists, under the same name", () => {
  const items = flattenNav(
    consoleNav({ projectId: P1, additions: [], revamp: true, entityPages: true }),
  );
  const byHref = new Map<string, string>();
  for (const item of items) if (!byHref.has(item.href)) byHref.set(item.href, item.label);
  for (const crumb of [
    ...fixesCrumbs(P1, true),
    ...shippedCrumbs(P1, true),
    ...searchQualityParentCrumbs(P1, true),
    ...sentimentCrumbs(P1, true),
    ...agentsCrumbs(P1, true),
  ]) {
    assert.equal(byHref.get(crumb.href ?? ""), crumb.label, `${crumb.label} is a rail item`);
  }
});
