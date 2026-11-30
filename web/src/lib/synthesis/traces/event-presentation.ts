export interface EventPresentation {
  label: string;
  description: string;
  markerClass: string;
  badgeClass: string;
}

export const EVENT_PRESENTATIONS: Readonly<Record<string, EventPresentation>> = {
  "ratel.experiment.results": {
    label: "Results",
    description: "Arm results recorded",
    markerClass: "bg-success",
    badgeClass: "border-success/25 bg-success/8 text-success",
  },
  "ratel.experiment.comparison": {
    label: "Comparison",
    description: "Serving and shadow results compared",
    markerClass: "bg-chart-3",
    badgeClass: "border-chart-3/25 bg-chart-3/8 text-chart-3",
  },
  "ratel.experiment.skip": {
    label: "Skip",
    description: "Arm evaluation skipped",
    markerClass: "bg-warm-muted",
    badgeClass: "border-warm-muted/25 bg-warm-muted/8 text-cream-dim",
  },
  "ratel.experiment.fallback": {
    label: "Fallback",
    description: "Serving moved to another arm",
    markerClass: "bg-warning",
    badgeClass: "border-warning/25 bg-warning/8 text-warning",
  },
  "ratel.experiment.drop": {
    label: "Drop",
    description: "Arm result excluded",
    markerClass: "bg-accent-mark",
    badgeClass: "border-accent-mark/25 bg-accent-mark/8 text-accent-mark",
  },
  "ratel.experiment.outcome": {
    label: "Outcome",
    description: "Delayed outcome recorded",
    markerClass: "bg-info",
    badgeClass: "border-info/25 bg-info/8 text-info",
  },
};

export function presentationFor(eventName: string): EventPresentation {
  return (
    EVENT_PRESENTATIONS[eventName] ?? {
      label: eventName.replace("ratel.experiment.", "").replace("ratel.", ""),
      description: "Experiment lifecycle event",
      markerClass: "bg-warm-muted",
      badgeClass: "border-warm-muted/25 bg-warm-muted/8 text-cream-dim",
    }
  );
}
