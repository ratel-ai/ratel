import assert from "node:assert/strict";
import { test } from "node:test";
import { presentationFor } from "./event-presentation";

test("presentationFor returns the branded presentation for known event names", () => {
  assert.deepEqual(
    [
      "ratel.experiment.results",
      "ratel.experiment.comparison",
      "ratel.experiment.skip",
      "ratel.experiment.fallback",
      "ratel.experiment.drop",
      "ratel.experiment.outcome",
    ].map(presentationFor),
    [
      {
        label: "Results",
        description: "Arm results recorded",
        markerClass: "bg-success",
        badgeClass: "border-success/25 bg-success/8 text-success",
      },
      {
        label: "Comparison",
        description: "Serving and shadow results compared",
        markerClass: "bg-chart-3",
        badgeClass: "border-chart-3/25 bg-chart-3/8 text-chart-3",
      },
      {
        label: "Skip",
        description: "Arm evaluation skipped",
        markerClass: "bg-warm-muted",
        badgeClass: "border-warm-muted/25 bg-warm-muted/8 text-cream-dim",
      },
      {
        label: "Fallback",
        description: "Serving moved to another arm",
        markerClass: "bg-warning",
        badgeClass: "border-warning/25 bg-warning/8 text-warning",
      },
      {
        label: "Drop",
        description: "Arm result excluded",
        markerClass: "bg-accent-mark",
        badgeClass: "border-accent-mark/25 bg-accent-mark/8 text-accent-mark",
      },
      {
        label: "Outcome",
        description: "Delayed outcome recorded",
        markerClass: "bg-info",
        badgeClass: "border-info/25 bg-info/8 text-info",
      },
    ],
  );
});

test("presentationFor falls back for unknown experiment events", () => {
  assert.deepEqual(presentationFor("ratel.experiment.mystery"), {
    label: "mystery",
    description: "Experiment lifecycle event",
    markerClass: "bg-warm-muted",
    badgeClass: "border-warm-muted/25 bg-warm-muted/8 text-cream-dim",
  });
});

test("presentationFor strips the Ratel prefix from other unknown events", () => {
  assert.equal(presentationFor("ratel.tool.call").label, "tool.call");
});
