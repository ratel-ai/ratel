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
        markerClass: "bg-brand-green",
        badgeClass: "border-brand-green/25 bg-brand-green/8 text-brand-green",
      },
      {
        label: "Comparison",
        description: "Serving and shadow results compared",
        markerClass: "bg-violet",
        badgeClass: "border-violet/25 bg-violet/8 text-violet",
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
        markerClass: "bg-amber",
        badgeClass: "border-amber/25 bg-amber/8 text-amber",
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
        markerClass: "bg-steel",
        badgeClass: "border-steel/25 bg-steel/8 text-steel",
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
