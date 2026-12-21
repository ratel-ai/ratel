import assert from "node:assert/strict";
import { test } from "node:test";
import { metricQuery } from "@/lib/contracts/query";
import { traceFilterFromSearch } from "@/lib/synthesis/traces/v2/filters";
import { alertFormQuery } from "@/lib/views/alerts/parse-rule";
import { formOf, sqlWidgetQuery } from "@/lib/views/dashboards/widget";
import { panelsOfAddress } from "@/lib/views/explore/state";
import { incidentDashboardHref, incidentLinks, incidentWindow } from "./links";
import type { AlertIncident } from "./types";

const PROJECT = "11111111-1111-4111-8111-111111111111";
const RULE = "44444444-4444-4444-8444-444444444444";
const OPENED = new Date("2026-11-24T10:00:00Z");
const NOW = new Date("2026-11-24T12:00:00Z");
const INCIDENT: AlertIncident = {
  id: "55555555-5555-4555-8555-555555555555",
  projectId: PROJECT,
  ruleId: RULE,
  ruleName: "Slow turns",
  query: alertFormQuery(formOf(metricQuery("latency", "p95", { filters: { models: ["gpt-5"] } }))),
  operator: "above",
  threshold: 2000,
  windowMinutes: 15,
  openedAt: OPENED,
  resolvedAt: new Date("2026-11-24T10:40:00Z"),
  resolution: "recovered",
  fireValue: 2500,
  peakValue: 3100,
  peakAt: new Date("2026-11-24T10:20:00Z"),
  fireEventId: null,
  recoveryEventId: null,
};

test("an incident's window starts as its fire's traces do, a window before the rule's, and ends when it resolved, or now", () => {
  assert.deepEqual(incidentWindow(INCIDENT, NOW), {
    preset: "exact",
    from: "2026-11-24T09:30:00.000Z",
    to: "2026-11-24T10:40:00.000Z",
  });
  const open = { ...INCIDENT, resolvedAt: null, resolution: null };
  assert.equal(incidentWindow(open, NOW).to, NOW.toISOString());
});

test("an incident links its page, its rule, its traces and its matching traces over its window", () => {
  const links = incidentLinks(INCIDENT, NOW);
  const window = ["exact", "2026-11-24T09:30:00.000Z", "2026-11-24T10:40:00.000Z"];
  assert.equal(links.incident, `/project/${PROJECT}/alerts/incidents/${INCIDENT.id}`);
  assert.equal(links.alert, `/project/${PROJECT}/alerts/${RULE}`);
  // The traces of the incident: the rule's filter, no check.
  assert.deepEqual(opened(links.traces), {
    path: `/project/${PROJECT}/traces/turns`,
    range: window,
    filter: { models: ["gpt-5"] },
  });
  // The matching traces: the rule's check too, over the whole incident.
  assert.deepEqual(opened(links.matching), {
    path: `/project/${PROJECT}/traces/turns`,
    range: window,
    filter: { models: ["gpt-5"], minDurationMs: 2000 },
  });
  assert.equal(links.check, "Traces of 2\u00a0s or longer");
  const matching = explored(links.matchingExplore);
  assert.deepEqual([matching.range, matching.chart], [window, "table"]);
  assert.match(matching.text, /where duration_ms >= 2000/);
  assert.equal(links.matchingRql, matching.text);
});

test("Open in Explore: the rule's measure as a line by the hour, over the incident's exact window", () => {
  const panel = explored(incidentLinks(INCIDENT, NOW).explore);
  assert.deepEqual(
    [panel.path, panel.range, panel.title, panel.chart],
    [
      `/project/${PROJECT}/explore`,
      ["exact", "2026-11-24T09:30:00.000Z", "2026-11-24T10:40:00.000Z"],
      "Slow turns",
      "line",
    ],
  );
  // An incident of more than 5 days reads by the day, as its chart does.
  const long = { ...INCIDENT, resolvedAt: new Date("2026-12-04T10:00:00Z") };
  assert.match(explored(incidentLinks(long, NOW).explore).text, /time_bucket\('1 day'/);
  assert.match(panel.text, /time_bucket\('1 hour'/);
  // Custom RQL text is the rule's own number.
  const custom = { ...INCIDENT, query: sqlWidgetQuery("select count(*) from traces") };
  const number = explored(incidentLinks(custom, NOW).explore);
  assert.deepEqual([number.chart, number.text], ["number", "select count(*) from traces"]);
});

test("a related dashboard opens on the incident's window", () => {
  const href = incidentDashboardHref(INCIDENT, "66666666-6666-4666-8666-666666666666", NOW);
  const url = new URL(href, "https://ratel.test");
  assert.deepEqual(
    [url.pathname, ...["range", "from", "to"].map((name) => url.searchParams.get(name))],
    [
      `/project/${PROJECT}/dashboards/66666666-6666-4666-8666-666666666666`,
      "exact",
      "2026-11-24T09:30:00.000Z",
      "2026-11-24T10:40:00.000Z",
    ],
  );
});

test("a deleted rule has no alert link; a malformed query has no traces links", () => {
  const deleted = incidentLinks({ ...INCIDENT, ruleId: null }, NOW);
  assert.equal(deleted.alert, null);
  assert.ok(deleted.matching);
  const malformed = incidentLinks({ ...INCIDENT, query: null }, NOW);
  assert.deepEqual(
    [
      malformed.traces,
      malformed.matching,
      malformed.matchingExplore,
      malformed.matchingRql,
      malformed.explore,
      malformed.check,
    ],
    [null, null, null, null, null, null],
  );
});

/** The path, the range and the filter of a Traces address. */
function opened(href: string | null) {
  assert.ok(href);
  const url = new URL(href, "https://ratel.test");
  const range = ["range", "from", "to"].map((name) => url.searchParams.get(name));
  return { path: url.pathname, range, filter: traceFilterFromSearch(url.search) };
}

/** The path, the range and the one panel of an Explore address. */
function explored(href: string | null) {
  assert.ok(href);
  const url = new URL(href, "https://ratel.test");
  const parsed = panelsOfAddress(url.search, url.hash.slice(1) || null);
  assert.ok(parsed?.ok);
  const [panel] = parsed.panels;
  assert.equal(panel.query.kind, "sql");
  const range = ["range", "from", "to"].map((name) => url.searchParams.get(name));
  return {
    path: url.pathname,
    range,
    chart: panel.chart,
    title: panel.title,
    text: panel.query.text,
  };
}
