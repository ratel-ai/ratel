import type { AlertBaseline } from "@/lib/console/onboarding/flow/alert-starters";
import { suggestedAlerts } from "@/lib/console/onboarding/flow/alert-starters";
import {
  type ScorerFacts,
  scorerStarters,
  starterDraft,
} from "@/lib/console/onboarding/flow/scorer-starters";
import type { AlertDraft } from "@/lib/views/alerts/types";
import type { ScorerDraft } from "@/lib/views/scorers/types";

/**
 * "What should I watch for you?": two alerts and one scorer, each at a line that comes from the
 * project's own runs when it has enough of them. The person turns off the ones they do not want,
 * and "Start watching" makes the rest in one action.
 */
export type WatchSignal = { id: string; name: string; detail: string } & (
  | { kind: "alert"; draft: Omit<AlertDraft, "destinationIds"> }
  | { kind: "scorer"; draft: ScorerDraft }
);

export type WatchFacts = {
  baseline: AlertBaseline;
  scorer: ScorerFacts;
  /** A model can judge a run: without one a judge would score nothing. */
  judge: boolean;
};

export function watchSignals({ baseline, scorer, judge }: WatchFacts): WatchSignal[] {
  const [starter] = scorerStarters({ ...scorer, content: scorer.content && judge });
  return [
    ...suggestedAlerts(baseline).map(
      ({ id, name, detail, draft }): WatchSignal => ({ id, kind: "alert", name, detail, draft }),
    ),
    ...(starter
      ? [
          {
            id: starter.id,
            kind: "scorer" as const,
            name: starter.name,
            detail: starter.detail,
            draft: starterDraft(starter),
          },
        ]
      : []),
  ];
}

type Made = { ok: true } | { ok: false; error: string };

export type WatchDeps = {
  /** The names of the alerts and the scorers that the project has: a signal is made one time. */
  existing(): Promise<Record<WatchSignal["kind"], ReadonlySet<string>>>;
  /** Where the alerts post; an error leaves them in the console. */
  destinations(): Promise<{ ids: string[]; problem?: string }>;
  createAlert(draft: AlertDraft): Promise<Made>;
  createScorer(draft: ScorerDraft): Promise<Made>;
};

export type WatchResult =
  | { ok: false; error: string }
  | {
      ok: true;
      made: string[];
      /** What could not be made, each with its reason; the others stay. */
      failed: { id: string; name: string; error: string }[];
      /** Slack could not take the alerts: they show in the console. */
      problem?: string;
    };

/** More than the card ever shows. */
const MAX_SIGNALS = 10;

/**
 * Makes the signals that the person chose, as the card showed them: the suggestions of now can be
 * others, when the project learned something while the card was open. They come from the browser,
 * so the shape is checked here, and `createAlert` and `createScorer` check each draft as the forms
 * of their own pages do. One that fails stops no other.
 */
export async function startWatching(given: unknown, deps: WatchDeps): Promise<WatchResult> {
  const chosen = Array.isArray(given) ? given.filter(isSignal) : [];
  if (chosen.length === 0) return { ok: false, error: "Choose at least one signal." };
  if (chosen.length !== (given as unknown[]).length || chosen.length > MAX_SIGNALS) {
    return { ok: false, error: "These signals cannot be read. Reload the page." };
  }
  const existing = await deps.existing();
  const { ids: destinationIds, problem } = chosen.some(({ kind }) => kind === "alert")
    ? await deps.destinations()
    : { ids: [], problem: undefined };
  const made: string[] = [];
  const failed: { id: string; name: string; error: string }[] = [];
  for (const signal of chosen) {
    if (existing[signal.kind].has(signal.name)) {
      made.push(signal.id);
      continue;
    }
    const result = await (signal.kind === "alert"
      ? deps.createAlert({ ...signal.draft, destinationIds })
      : deps.createScorer(signal.draft)
    ).catch((): Made => ({ ok: false, error: "Try again." }));
    if (result.ok) made.push(signal.id);
    else failed.push({ id: signal.id, name: signal.name, error: result.error });
  }
  return { ok: true, made, failed, ...(problem ? { problem } : {}) };
}

function isSignal(value: unknown): value is WatchSignal {
  const signal = value as Partial<WatchSignal> | null;
  return (
    typeof signal === "object" &&
    signal !== null &&
    typeof signal.id === "string" &&
    typeof signal.name === "string" &&
    (signal.kind === "alert" || signal.kind === "scorer") &&
    typeof signal.draft === "object" &&
    signal.draft !== null
  );
}
