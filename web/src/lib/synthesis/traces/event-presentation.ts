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
    markerClass: "bg-brand-green",
    badgeClass: "border-brand-green/25 bg-brand-green/8 text-brand-green",
  },
  "ratel.experiment.comparison": {
    label: "Comparison",
    description: "Serving and shadow results compared",
    markerClass: "bg-violet",
    badgeClass: "border-violet/25 bg-violet/8 text-violet",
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
    markerClass: "bg-amber",
    badgeClass: "border-amber/25 bg-amber/8 text-amber",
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
    markerClass: "bg-steel",
    badgeClass: "border-steel/25 bg-steel/8 text-steel",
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
