// First: lets node load the components' stylesheet imports, and gives the router contexts.

import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { HALLUCINATIONS_DESCRIPTION } from "@/components/console/hallucinations/copy";
import { GroupDonut } from "@/components/console/hallucinations/GroupDonut";
import { HallucinationsSkeleton } from "@/components/console/hallucinations/HallucinationsSkeleton";
import { ringArcs } from "@/components/console/health/v2/ring";
import { hallucinationsLinks } from "@/lib/views/health/hallucinations/page-links";
import {
  buildHallucinationsPage,
  type PageFinding,
} from "@/lib/views/health/hallucinations/page-model";
import { parseHallucinationsQuery } from "@/lib/views/health/hallucinations/paths";
import { render } from "@/lib/views/tasks/test-support";

/**
 * The two rings as a reader gets them before any pointing: what each slice
 * says, where it leads, what the middle says, and the arcs' share of the
 * circle. A slice of nothing is not drawn.
 */

const CIRCUMFERENCE = 2 * Math.PI * 46;

/** Each drawn arc's dash length, in order. */
const arcs = (html: string): number[] =>
  [...html.matchAll(/stroke-dasharray="([\d.]+) [\d.]+"/g)].map((match) => Number(match[1]));

function finding(kind: string, i: number): PageFinding {
  return {
    id: `f-${kind}-${i}`,
    turnId: `t-${i}`,
    sessionId: `s-${i}`,
    stepOrdinal: 1,
    eventId: null,
    kind,
    toolId: "update_task",
    requestedToolId: null,
    evidence: "entity_not_found",
    repeats: 1,
    worked: false,
    occurredAt: new Date(Date.UTC(2026, 8, 1, 9, i)),
  };
}

test("the group ring: a linked slice per group with findings, the groups beside it, the count in the middle", () => {
  const model = buildHallucinationsPage(
    {
      projectId: "p1",
      windowDays: 30,
      findings: [
        finding("unknown_reference", 1),
        finding("unknown_reference", 2),
        finding("unknown_reference", 3),
        finding("unknown_tool", 4),
      ],
      turns: 100,
      lastReadAt: new Date("2026-09-02T00:00:00Z"),
      capped: false,
    },
    parseHallucinationsQuery({}),
  );
  const html = render(createElement(GroupDonut, { links: hallucinationsLinks(model), total: 4 }), {
    pathname: "/project/p1/health/hallucinations",
  });
  assert.deepEqual(
    [...html.matchAll(/data-hallucination-slice="([a-z]+)"/g)].map((match) => match[1]),
    ["tool", "input"],
    "a group with no finding has no slice",
  );
  assert.match(
    html,
    /aria-label="Hallucinations by group: Tool hallucinations 25%, Input hallucinations 75%"/,
  );
  assert.match(
    html,
    /<a[^>]*data-hallucination-slice="input"[^>]*href="\/project\/p1\/health\/hallucinations\?group=input"/,
  );
  assert.match(html, /data-hallucination-donut-middle=""[^]*>4<[^]*hallucinations/);
  // Every group is listed beside the ring, the empty one too.
  assert.deepEqual(
    [...html.matchAll(/data-hallucination-group="([a-z]+)"/g)].map((match) => match[1]),
    ["tool", "input", "answer", "completion"],
  );
  const [tool, input] = arcs(html);
  assert.ok(Math.abs(tool! - (0.25 * CIRCUMFERENCE - 2)) < 0.01);
  assert.ok(Math.abs(input! - (0.75 * CIRCUMFERENCE - 2)) < 0.01);
});

test("an open group's kinds: a ribbon to each, as thick as its share of the group, beside the row and under it", () => {
  const model = buildHallucinationsPage(
    {
      projectId: "p1",
      windowDays: 30,
      findings: [
        finding("unknown_reference", 1),
        finding("unknown_reference", 2),
        finding("unknown_reference", 3),
        finding("value_not_allowed", 4),
      ],
      turns: 100,
      lastReadAt: new Date("2026-09-02T00:00:00Z"),
      capped: false,
    },
    parseHallucinationsQuery({ group: "input" }),
  );
  const html = render(createElement(GroupDonut, { links: hallucinationsLinks(model), total: 4 }), {
    pathname: "/project/p1/health/hallucinations",
  });
  // Two drawings (beside the row, and under it on a narrow page), one ribbon per kind in each.
  assert.equal((html.match(/data-hallucination-ribbons="input"/g) ?? []).length, 2);
  assert.deepEqual(
    [...html.matchAll(/data-hallucination-ribbon="([a-z_]+)"/g)].map((match) => match[1]),
    ["unknown_reference", "value_not_allowed", "unknown_reference", "value_not_allowed"],
  );
  assert.match(html, /<path[^>]*data-hallucination-ribbon="unknown_reference"[^>]*fill-chart-3/);
  assert.doesNotMatch(
    html,
    /data-hallucination-kinds[^]*lucide-chevron-right/,
    "no arrows to the kinds",
  );
});

test("the rings' arcs: each starts where the ones before it end, less a gap between two slices", () => {
  const arcs = ringArcs([0.5, 0.25, 0.25], (share) => share);
  assert.deepEqual(
    arcs.map(({ offset }) => Math.round(offset * 100) / 100),
    [0, Math.round(0.5 * CIRCUMFERENCE * 100) / 100, Math.round(0.75 * CIRCUMFERENCE * 100) / 100],
  );
  assert.ok(Math.abs(arcs[0]!.length - (0.5 * CIRCUMFERENCE - 2)) < 0.01);
  // One slice has no gap to leave; a sliver still shows.
  assert.ok(Math.abs(ringArcs([1], (share) => share)[0]!.length - CIRCUMFERENCE) < 0.01);
  assert.equal(ringArcs([0.0001, 0.9999], (share) => share)[0]!.length, 0.5);
});

// First: lets node load the components' stylesheet imports, and gives the router contexts.

test("the page's skeleton has its shape: three numbers, the ring beside its groups, then the table", () => {
  const html = render(createElement(HallucinationsSkeleton), {
    pathname: "/project/p1/health/hallucinations",
  });
  assert.match(html, />Hallucinations</);
  assert.ok(html.includes(HALLUCINATIONS_DESCRIPTION.replaceAll("'", "&#x27;")));
  assert.equal((html.match(/data-skeleton-stat=""/g) ?? []).length, 3);
  assert.match(html, /data-skeleton-ring=""/);
  assert.equal((html.match(/data-skeleton-group=""/g) ?? []).length, 3);
  assert.match(html, /data-skeleton-table=""/);
});
