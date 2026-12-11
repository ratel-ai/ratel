// "comparison browser renders the filtered page it was given" in ranking-ui.test.ts covers these cases.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ComparisonRow } from "@/components/console/calibration/ComparisonRow";
import { SelectionRankingDiff } from "@/components/console/calibration/SelectionRankingDiff";
import type { RankingComparisonRowView } from "@/lib/synthesis/experiments/calibration-types";

/** Nightly lane: cases of `ranking-ui.test.ts` that its comparison browser case covers. */

test("ranking diff exposes matching rows for linked hover and keyboard focus", () => {
  const html = renderToStaticMarkup(
    createElement(SelectionRankingDiff, {
      servedArm: "legacy",
      shadowArm: "ratel",
      servedResultIds: ["pippo", "pluto"],
      shadowResultIds: ["pluto", "pippo"],
      servedResultScores: [1, 0.8],
      shadowResultScores: [0.9, 0.7],
    }),
  );

  assert.equal(html.match(/data-ranking-id="pippo"/g)?.length, 2);
  assert.equal(html.match(/tabindex="0"/g)?.length, 4);
});

test("comparison row keeps only top results and change counts in its summary", () => {
  const html = renderToStaticMarkup(
    createElement(ComparisonRow, {
      row: comparisonRow(),
      index: 0,
      animate: false,
      href: "/selection/sel-1",
      open: false,
      onToggle: () => {},
    }),
  );
  assert.match(html, /<summary/);
  const summary = html.slice(html.indexOf("<summary"), html.indexOf("</summary>"));

  assert.match(summary, /get_document_content/);
  assert.match(summary, /search_document_chunks/);
  // Signed counts, not "2 moved" in a pill: sign and colour carry the direction.
  assert.match(summary, /↕2/);
  assert.doesNotMatch(summary, /moved|dropped|added/);
  assert.doesNotMatch(summary, /100%|top-1 ✗|order ✗|k=2|inspect/);
  assert.match(html, /data-comparison-detail/);
  assert.match(html, /k=2/);
  assert.match(html, /legacy · ok/);
  assert.match(html, /ratel · ok/);
  assert.match(html, /inspect →/);
});

test("the summary shows the latency difference, not both timings", () => {
  // "812ms → 36ms" plus a delta chip made the reader subtract; the row states
  // the answer and keeps the raw pair in the title.
  const html = renderToStaticMarkup(
    createElement(ComparisonRow, {
      row: comparisonRow(),
      index: 0,
      animate: false,
      href: null,
      open: false,
      onToggle: () => {},
    }),
  );
  const summary = html.slice(html.indexOf("<summary"), html.indexOf("</summary>"));
  // Fixture: served 120ms, shadow 80ms. The row states the 40ms the reader
  // would otherwise have to work out, and keeps the pair in the title.
  assert.match(summary, /−40ms/);
  assert.match(summary, /title="shadow 80ms vs served 120ms"/);
  assert.doesNotMatch(summary, /→/);
});

function comparisonRow(): RankingComparisonRowView {
  return {
    selectionId: "sel-1",
    occurredAt: new Date("2026-08-10T12:00:00.000Z"),
    traceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    query: "mark the task done",
    servedArm: "legacy",
    shadowArm: "ratel",
    servedOutcome: "ok",
    shadowOutcome: "ok",
    servedDurationMs: 120,
    shadowDurationMs: 80,
    top1: false,
    exactOrder: false,
    agreementK: 2,
    matchScore: 1,
    servedResultIds: ["get_document_content", "search_tasks"],
    shadowResultIds: ["search_document_chunks", "search_tasks"],
    servedResultScores: [1, 0.8],
    shadowResultScores: [0.9, 0.7],
    diffSummary: { stable: 0, moved: 2, dropped: 0, added: 0 },
  };
}
