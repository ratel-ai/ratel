/**
 * The sample step of the onboarding: three beats on the sample project (Site Copilot), each from
 * the sample's own data. The finding is a tool that fails, read from its spans; the fix is the one
 * the Fixes page lists for that tool; the guard is the alert the project agent proposes. The
 * beats explain what Ratel does on an example: nothing is made, the person clicks through. Each
 * beat is shown, not told: a number, a run, a change, a rule. Pure: the
 * step's panel reads the data and asks here for the few figures and words it shows.
 */

export const SAMPLE_BEATS = ["finding", "fix", "guard"] as const;

export type SampleBeat = (typeof SAMPLE_BEATS)[number];

export const SAMPLE_BEAT_LABEL: Readonly<Record<SampleBeat, string>> = {
  finding: "Find",
  fix: "Fix",
  guard: "Guard",
};

/**
 * The example of the welcome card ("See how I work"): the story of the sample project, in fixed
 * figures. They are of the example only, and the card says so: nothing here is read from a project.
 */
export const SAMPLE_EXAMPLE = {
  tool: "track_material_delivery",
  share: 18,
  failures: 23,
  calls: 128,
  fix: {
    problem: "The tool gets an order number that does not exist.",
    title: "Look up the order before tracking it",
    how: "A change to the prompt, tested on past runs. You get it as a pull request.",
  },
  guard: {
    title: "Delivery tracking fails",
    rule: "Error rate above 10% over 1 hour",
  },
} as const;

/** The beat after this one; null after the last. */
export function beatAfter(beat: SampleBeat): SampleBeat | null {
  return SAMPLE_BEATS[SAMPLE_BEATS.indexOf(beat) + 1] ?? null;
}

/** What the sample's spans say of the tool that fails (`SiteAgentFacts`, the agent's demo reads). */
export type SampleToolFacts = {
  tool: string;
  calls: number;
  failures: number;
};

export type SampleFinding = {
  tool: string;
  /** The share of the tool's calls that failed, in whole percent. */
  share: number;
  failures: number;
  calls: number;
};

/**
 * The finding as figures: the beat shows the share as its one big number and the counts under
 * it, with no sentence. Null when the tool did not fail in the window (a very small seed).
 */
export function sampleFinding(facts: SampleToolFacts): SampleFinding | null {
  if (facts.failures <= 0 || facts.calls <= 0) return null;
  return {
    tool: facts.tool,
    share: Math.round((facts.failures / facts.calls) * 100),
    failures: facts.failures,
    calls: facts.calls,
  };
}

/** A fix as the Fixes page lists it: only what the beat shows. */
export type SampleFixSource = {
  id: string;
  title: string;
  subject: { tools: readonly { label: string }[] };
  issues: readonly unknown[];
  actions: { copy: { label: string; text: string } | null };
};

export type SampleFix = {
  id: string;
  title: string;
  /** The change as a prompt for a coding agent. */
  prompt: string;
};

/**
 * The fix of the finding: the first open fix about the tool alone that resolves an issue and has
 * a prompt to copy. The list comes biggest effect first, so the first match is the one the Fixes
 * page ranks highest. Null while the sample's first reading is still being made.
 */
export function sampleFix(fixes: readonly SampleFixSource[], tool: string): SampleFix | null {
  const about = fixes.filter(
    (fix) =>
      fix.actions.copy !== null &&
      fix.subject.tools.length === 1 &&
      fix.subject.tools[0]?.label === tool,
  );
  const found = about.find((fix) => fix.issues.length > 0) ?? about[0];
  if (!found?.actions.copy) return null;
  return { id: found.id, title: found.title, prompt: found.actions.copy.text };
}

/** A proposal card's alert, as the guard beat says it: its name and its rule, no prose. */
export type SampleGuard = {
  cardId: string;
  title: string;
  /** The alert's rule in a few words ("Error rate above 15% over 1 hour"); null when not an alert. */
  rule: string | null;
  /** False once the card is decided: the beat then only leads on. */
  open: boolean;
};

const MEASURE_LABEL: Readonly<Record<string, string>> = {
  error_rate: "Error rate",
  cost: "Cost",
  latency: "Duration",
  count: "Runs",
};

function windowLabel(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? "1 day" : `${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? "1 hour" : `${minutes / 60} hours`;
  return `${minutes} minutes`;
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

/**
 * The rule of the alert a proposal card makes, from its action (`change_alert` with an alert to
 * create): the measure, the side, the threshold and the window. Null for any other action, or an
 * alert whose rule this cannot say in a few words: the beat then shows the card's title alone.
 */
export function guardRule(action: { operationId: string; params: unknown } | null): string | null {
  if (action?.operationId !== "change_alert") return null;
  const alert = record(record(action.params)?.alert);
  const query = record(alert?.query);
  const measures = Array.isArray(query?.measures) ? query.measures : [];
  const measure = record(measures[0])?.measure;
  const { operator, threshold, windowMinutes } = alert ?? {};
  if (typeof measure !== "string" || typeof threshold !== "number") return null;
  if (operator !== "above" && operator !== "below") return null;
  if (typeof windowMinutes !== "number" || windowMinutes <= 0) return null;
  const label = MEASURE_LABEL[measure];
  if (!label) return null;
  const value = measure === "error_rate" ? `${Math.round(threshold * 100)}%` : String(threshold);
  return `${label} ${operator} ${value} over ${windowLabel(windowMinutes)}`;
}
