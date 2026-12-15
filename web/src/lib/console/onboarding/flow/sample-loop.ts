/**
 * The sample step of the onboarding: three beats on the sample project (Site Copilot), each from
 * the sample's own data. The finding is a tool that fails, read from its spans; the fix is the one
 * the Fixes page lists for that tool; the guard is the project agent's proposal card, an alert
 * that Accept makes. Pure: the step's panel reads the data and asks here what to say.
 */

export const SAMPLE_BEATS = ["finding", "fix", "guard"] as const;

export type SampleBeat = (typeof SAMPLE_BEATS)[number];

export const SAMPLE_BEAT_LABEL: Readonly<Record<SampleBeat, string>> = {
  finding: "Finding",
  fix: "Fix",
  guard: "Guard",
};

/** The beat after this one; null after the last. */
export function beatAfter(beat: SampleBeat): SampleBeat | null {
  return SAMPLE_BEATS[SAMPLE_BEATS.indexOf(beat) + 1] ?? null;
}

/** What the sample's spans say of the tool that fails (`SiteAgentFacts`, the agent's demo reads). */
export type SampleToolFacts = {
  tool: string;
  calls: number;
  failures: number;
  timeouts: number;
};

export type SampleFinding = {
  tool: string;
  /** The claim with its numbers: "18 of 80 calls failed in 30 days (23%)". */
  claim: string;
  /** What the failures were, in one sentence; null when the spans do not tell. */
  detail: string | null;
};

/** The finding, or null when the tool did not fail in the window (a very small seed). */
export function sampleFinding(facts: SampleToolFacts): SampleFinding | null {
  if (facts.failures <= 0 || facts.calls <= 0) return null;
  const share = Math.round((facts.failures / facts.calls) * 100);
  const others = facts.failures - facts.timeouts;
  const parts = [
    facts.timeouts > 0 ? `${facts.timeouts} timed out after 30 s` : null,
    others > 0 ? `${others} got an error back` : null,
  ].filter((part): part is string => part !== null);
  return {
    tool: facts.tool,
    claim: `${facts.failures} of ${facts.calls} calls failed in 30 days (${share}%)`,
    detail: parts.length > 0 ? `${parts.join(", ")}.` : null,
  };
}

/** A fix as the Fixes page lists it: only what the beat shows. */
export type SampleFixSource = {
  id: string;
  title: string;
  why: string;
  subject: { tools: readonly { label: string }[] };
  issues: readonly unknown[];
  evidence: { label: string } | null;
  actions: { copy: { label: string; text: string } | null };
};

export type SampleFix = {
  id: string;
  title: string;
  why: string;
  /** "Early", "Solid" or "Strong"; null when the fix states none. */
  evidence: string | null;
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
  return {
    id: found.id,
    title: found.title,
    why: found.why,
    evidence: found.evidence?.label ?? null,
    prompt: found.actions.copy.text,
  };
}

/** A proposal card's alert, as the guard beat says it. */
export type SampleGuard = {
  cardId: string;
  title: string;
  summary: string;
  why: string | null;
  /** False once the card is decided: the beat then only says what was done. */
  open: boolean;
};
