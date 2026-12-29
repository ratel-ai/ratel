import type { TaskColorSlot } from "@ratel/design-system/task-colors";
import type { EffectChip } from "@/lib/synthesis/tool-crafter/suggestion-model";
import type { CraftKind } from "@/lib/synthesis/tool-crafter/types";
import type { EvidenceFact } from "@/lib/synthesis/tool-crafter/view";
import type { NewToolTally } from "@/lib/views/eval-gate/types";
import type { ArchivedFix } from "@/lib/views/fixes/archived";
import type { FixGroup } from "@/lib/views/fixes/groups";
import type { FixKind } from "@/lib/views/fixes/kinds";
import type { FixMeasured } from "@/lib/views/fixes/session-effect";
import type { SessionSuggestion } from "@/lib/views/fixes/session-suggestions";
import type { FrictionMove, IssueGain } from "@/lib/views/health/task-issues/gain";
import type { SuggestionRow } from "@/lib/views/quality/suggestions";

/**
 * One Fix: a concrete change that would make the agent better, whichever
 * engine found it. Every source (a drafted change of Tasks, a rewrite of
 * Quality, an issue of Agent health that names a change) becomes this shape,
 * so Fixes, a task's page, a topic's panel and the Overview read one model.
 *
 * Plain, serializable data: the page hands it to the client as is.
 */

/**
 * Which engine the fix came from. Never shown; it decides the actions that
 * exist. `intent`: an intent's own numbers (a skill for an intent no skill
 * covers, `skill-gaps.ts`). `session`: a stored session issue that names a
 * change (`session-issues.ts`, behind `sessionIssues`). `ability`: something people ask for that
 * the agent has no tool for (`ability-fixes.ts`, behind `sessionIssues` and `sentimentAnalysis`).
 * `hallucination`: a cause the traces prove behind hallucinations (`hallucination-fixes.ts`,
 * behind `hallucinationDetection`).
 */
export type FixSource =
  | "rewrite"
  | "craft"
  | "issue"
  | "intent"
  | "session"
  | "ability"
  | "prompt"
  | "hallucination";

/** `applied` exists only for rewrites, the one change Cloud makes itself. */
export type FixStatus = "open" | "applied";

export interface FixToolRef {
  id: string;
  label: string;
  /** The tool on Catalog. */
  href: string;
}

export interface FixTaskRef {
  id: string;
  label: string;
  /** The task's color slot when it is one of the busiest three; null wears neutral. */
  color: TaskColorSlot | null;
  href: string;
}

export interface FixTopicRef {
  id: string;
  label: string;
  href: string;
}

/** What the fix touches: tools, the tasks that run them, the topics those serve. */
export interface FixSubject {
  tools: FixToolRef[];
  tasks: FixTaskRef[];
  topics: FixTopicRef[];
}

/** An issue the fix resolves, as Agent health states it. */
export interface FixIssueRef {
  id: string;
  kind: string;
  /** Three to six plain words: "Wrong tool keeps showing up". */
  title: string;
  /** The claim with its numbers. */
  claim: string;
  /** What it costs today, one sentence. */
  cost: string;
  /** Its headline figure, the number Agent health shows on its row: "41%" and "of lists". */
  figure: { display: string; caption: string } | null;
  href: string;
  /** Set on a session issue: its id on Session issues (`<kind>:<subject>`), which is where it opens. Absent on Agent health's own. */
  problemId?: string;
  /**
   * Set on a session issue with proven fixes (`sessionIssues`): up to five sessions it was seen in,
   * each opening with the issue's calls marked. Absent otherwise.
   */
  sessions?: { id: string; href: string }[];
}

/** What making the fix would do, from the source's own measurement. */
export interface FixEffect {
  /** Measured token, cost and waiting savings as one plain-text line. */
  value: string;
  /** The complete savings line for the Panel. */
  figure: string;
  /** Empty when the figure includes all units. */
  unit: string;
  /** Additional measurement context, when available. */
  detail: string | null;
  /** Good, bad or no change for the reader. */
  tone: "good" | "bad" | "neutral";
  /** A replay of past searches, or the agent's own runs. */
  basis: "replay" | "runs";
  /** The other numbers it moves, shown as marks beside the headline in the row; the headline is not repeated. */
  also: EffectReading[];
}

/** One more number a fix moves: the mark a row shows, and the whole reading for its tooltip. */
export interface EffectReading {
  icon: EffectChip["icon"];
  /** "−686 ms/request waiting", with how it adds up when the source said: "40 model calls × $0.0095 per model call". */
  label: string;
}

/** What the fix saves over the window, when the source measured it; summed with care (`fixStats`). */
export interface FixGain {
  /** Days covered by the source. Null when the source window is unknown. */
  windowDays: number | null;
  roundTrips: number;
  calls: number;
  tokens: number | null;
  usd: number | null;
  ms: number | null;
  /**
   * Set on a session issue's fix: the calls its issue wastes over the window
   * (failed, or extra) and the argument bytes it sends again, said first in
   * its effect. Absent on every other fix.
   */
  wasted?: { calls: number; failed: boolean; bytes: number };
}

/** Window totals. Null means that the source did not measure the metric. */
export interface FixSavings {
  tokens: number | null;
  usd: number | null;
  ms: number | null;
}

/** Usage totals. Legacy callers without a window cover 30 days. */
export type FixUsage = FixSavings & { windowDays?: number };

export interface FixSavingsEntry {
  /** Days covered by absolute savings. Aggregates use one day. */
  windowDays: number;
  absolute: FixSavings;
  /** Saving divided by usage. Null when usage is unknown or zero. */
  relative: FixSavings;
}

export interface FixSavingsSummary {
  total: FixSavingsEntry;
  tasks: (FixSavingsEntry & { task: FixTaskRef })[];
}

export type EvidenceStrength = "early" | "solid" | "strong";

export interface FixEvidence {
  strength: EvidenceStrength;
  /** "Early", "Solid", "Strong". */
  label: string;
  /** What it stands on: "Missed 9 searches · Seen it run", "Seen 69 times in this window". */
  detail: string;
}

/** Only the actions that really work for this fix's source. */
export interface FixActions {
  /** Apply a rewrite (Cloud writes the searchable description override). */
  apply: boolean;
  dismiss: boolean;
  /** Put an applied rewrite back. */
  revert: boolean;
  /** Mark a session issue's fix as made (`trace_session_issues.status = fixed`); absent for every other source. */
  markApplied?: boolean;
  /** Put a session issue's applied fix back among the open ones (`fixed` to `open`); absent for every other fix. */
  reopen?: boolean;
  /** The one tool on Catalog, for single-tool fixes. */
  catalogHref: string | null;
  /** The change as text to paste into the customer's own agent or code. */
  copy: { label: string; text: string } | null;
  /**
   * For a description fix, Quality › Descriptions, where it is applied: the
   * rewrite open when there is one, else its tool. Null for every other group.
   */
  descriptionHref: string | null;
}

/** A rewrite's panel: Quality's before and after, reused as is. */
export interface RewriteDetail {
  source: "rewrite";
  row: SuggestionRow;
  /** Said beside Apply when nothing has fetched the overrides recently. */
  caveat: string | null;
}

/** A drafted change's panel: what it is, what it is worth, and the change to paste. */
export interface CraftDetail {
  source: "craft";
  /** The drafted kind, for its small drawing of the change (KindMotion). */
  craftKind: CraftKind;
  /** What this kind of change is, in one or two plain sentences. */
  plain: string;
  /** Up to three facts with their numbers. */
  why: string[];
  /** What one application removes, then the window's totals. */
  worth: EffectChip[];
  /** What the totals count: "over the window · 41 runs"; null when nothing is counted. */
  worthCaption: string | null;
  replay: { verdict: "better" | "same" | "worse"; delta: string | null } | null;
  /** The steps on the customer's side, in plain words. */
  change: string[];
  facts: EvidenceFact[];
  /** The tools involved, as the agent declares them today. */
  sources: { id: string; name: string; description: string }[];
  /** The drafted definitions to ship (JSON, and TypeScript and Python stubs); empty for kinds that are a note. */
  crafted: { name: string; json: string; typescript: string; python: string }[];
}

/** An issue-only fix's panel: the change Agent health names. */
export interface IssueDetail {
  source: "issue";
  /** Each issue's "What to do" sentence, once each. */
  changes: string[];
  caveat: string | null;
}

/** An intent's own fix: the change in plain words, and the steps the skill would run. */
export interface IntentDetail {
  source: "intent";
  /** The change, one line each. */
  changes: string[];
  /** The steps, in their usual order (catalog tool ids; the subject's pins carry their names). */
  steps: string[];
  caveat: string | null;
}

/** A session issue's fix: the change the issue names, and the issue's own numbers. */
export interface SessionIssueDetail {
  source: "session";
  /** Each issue's "What to change" sentence, once each. */
  changes: string[];
  caveat: string | null;
  /** Sessions, calls, tool time, and model cost when the sessions sent a priced model call. */
  figures: { label: string; value: string }[];
  /**
   * What to change, as steps (`session-suggestions.ts`): the leading issue's
   * first, then one for each other issue the fix gathers that asks something
   * else. The Panel shows these in place of `changes`.
   */
  suggestions?: SessionSuggestion[];
  /** Set once the fix is marked applied: how often the issue happened before, how often since, and the verdict. */
  measured?: FixMeasured;
  /** Set for a Project Agent's fix (`agent_fix`): the cause it found, its check, and its investigation. */
  agent?: AgentFixFinding;
}

/** What a Project Agent investigation found behind its fix, checked on the project's traces. */
export interface AgentFixFinding {
  cause: string;
  /** "true in 9 of 10 sessions with the issue, 0 of 12 without". */
  check: string;
  /** "Found by Ratel's agent, checked on your traces". */
  mark: string;
  investigation: { label: string; threadId: string; href: string };
}

/**
 * What Session issues adds to a fix another source opened (Agent health found
 * the same change): the session issues' numbers, and their suggestion.
 */
export interface FixSessionEvidence {
  figures: { label: string; value: string }[];
  suggestions: SessionSuggestion[];
}

/** The change behind hallucinations of one cause for the whole agent, where it happens, and the conversations that prove it: they are its test too. */
export interface HallucinationDetail {
  source: "hallucination";
  /** Times it happened in the window. */
  occurrences: number;
  /** The hallucinations read, whatever their cause: every one of the window, or its newest when `capped`. */
  found: number;
  capped: boolean;
  windowDays: number;
  /** The change, in one or two sentences, then step by step. */
  change: string;
  steps: string[];
  /** Where it happens in the agent, most often first, with what to change there. */
  places: { tool: string; change: string; occurrences: number; firstAt: string }[];
  /** How to know that it worked. */
  test: string;
  cases: {
    turnId: string;
    /** The kind of hallucination, in words. */
    kind: string;
    tool: string;
    /** What the person asked; null where no conversation was captured. */
    ask: string | null;
    got: string;
    want: string;
    /** The turn in Traces, on its call. */
    href: string;
  }[];
}

/**
 * A proposed prompt edit (`prompt-edits`, RTL-2303): the exact version the failed runs used, the
 * candidate, the runs it stands on, and what a person can do with it now.
 */
export interface PromptEditDetail {
  source: "prompt";
  proposalId: string;
  /** `catalog`: a Catalog prompt, published by an explicit act. `code`: a prompt in the code, by a pull request. */
  target: "catalog" | "code";
  promptId: string | null;
  codeAgentId: string | null;
  promptName: string;
  /** The page of the prompt in the Catalog; null for a code prompt. */
  promptHref: string | null;
  /** `drafting`, `ready`, `failed`, `budget_refused`, `published`, `pr_open` or `blocked`. */
  status: string;
  /** "v3" for a Catalog prompt, the commit for a code prompt. */
  baseLabel: string;
  baseVersion: string;
  baseText: string;
  /** The live Catalog version now; null for a code prompt. */
  liveVersion: number | null;
  candidateId: string | null;
  candidateText: string | null;
  /** "v4" when published now, "candidate" before. */
  candidateLabel: string;
  /** Why the change, from the draft; why it failed, when it did. */
  summary: string;
  pattern: string;
  evidence: {
    failedRuns: number;
    windowDays: number;
    traces: { id: string; href: string }[];
    errors: string[];
    /**
     * Where the runs' prompt version comes from (ADR-0030): `sdk` (each run named it), `text_match`
     * (ingest found its text in the runs' system text) or `live_at_time` (the version live then).
     */
    versionSource: "sdk" | "text_match" | "live_at_time";
  };
  /** The live Catalog prompt moved past the base: the draft must be made again. */
  baseMoved: boolean;
  blockedReason: string | null;
  prUrl: string | null;
  /** The version the candidate became when it was published. */
  publishedVersion: string | null;
  /** After a publish: the version that Restore publishes again. */
  restoreVersion: number | null;
  /** The content key of the change: base, candidate and live version. */
  versionKey: string;
}

export type FixDetail =
  | RewriteDetail
  | CraftDetail
  | IssueDetail
  | IntentDetail
  | SessionIssueDetail
  | HallucinationDetail
  | PromptEditDetail;

export interface Fix {
  /** `rewrite:<proposal id>`, `craft:<proposal id>`, `issue:<issue id>`, `intent:<intent id>`, `session:<stored session issue id>`, `ability:<hash>` or `hallucination:<its cause>`. */
  id: string;
  source: FixSource;
  sourceId: string;
  /** Other ids that open this fix: a merged draft, and `issue:<id>` of each issue it resolves. */
  aliases: string[];
  /** Verb first, plain: "Rewrite lookup_order's searchable description". */
  title: string;
  /** The title without names, for rows and panels that show them as pins: "Merge 2 tools into one". */
  short: string;
  /** One line with its numbers: the issue it resolves, else the source's own evidence. */
  why: string;
  kind: FixKind;
  kindLabel: string;
  /** What a person does with it, the table it is listed in (`groups.ts`). */
  group: FixGroup;
  status: FixStatus;
  subject: FixSubject;
  /**
   * The intent the fix was found in, for "for {Intent}": an intent's own
   * two-tool merge, or a skill for an intent no skill covers. Absent for
   * every other fix, and when the intent's name could not be read.
   */
  intent?: FixTopicRef;
  effect: FixEffect | null;
  gain: FixGain | null;
  /** A tool to build: what a test on past runs proved. Absent when none did. */
  toolTest?: NewToolTally;
  /** Set when its issue slowed tasks down: the share of tasks completed after friction, now and with the issue gone (`friction.ts`). */
  friction?: FrictionMove;
  /** A tool to build that a draft found covered, listed again: its next draft asks again. */
  recheck?: true;
  evidence: FixEvidence | null;
  issues: FixIssueRef[];
  actions: FixActions;
  detail: FixDetail;
  /**
   * Biggest effect first (`compareFixes`): tier 0 has a measured effect on
   * solid evidence and `score` is how often it applies; tier 1 resolves an
   * issue and `score` is the worst issue's severity, `count` its size; tier 2
   * is measured on early evidence; tier 3 has neither; tier 4 measured worse.
   */
  rank: { tier: number; score: number; count: number };
  /** ISO time the rewrite was applied, for the Applied list. */
  appliedAt: string | null;
  /** Set when session issues joined a fix of another source: what they add to it. */
  session?: FixSessionEvidence;
  /**
   * ISO time the fix was found, for the release filter: a rewrite or drafted change when it was
   * proposed, an issue's fix when its earliest issue was first seen. Null when the source keeps
   * no time (a skill for an intent is derived on every read).
   */
  foundAt: string | null;
}

export interface FixStats {
  /** Open fixes. */
  open: number;
  /** Open fixes Cloud can apply itself. */
  ready: number;
  /** Open fixes that resolve at least one issue, and the distinct issues they resolve. */
  fromIssues: number;
  issues: number;
  /** Distinct tools the open fixes touch. */
  tools: number;
  /** Model round trips the open fixes save over their window, overlapping fixes counted once; null when none measured any. */
  roundTripsSaved: number | null;
  savings: FixSavingsSummary;
  /** Open fixes by the strength of their evidence; `none` has no evidence to weigh. */
  evidence: Record<EvidenceStrength | "none", number>;
}

/** Everything Fixes renders. */
export interface FixesModel {
  projectId: string;
  /** Biggest effect first. */
  open: Fix[];
  /** Rewrites already applied, newest first: they can still be reverted. */
  applied: Fix[];
  /**
   * Session issues' fixes a person marked applied, newest first, each with its
   * before and after (`detail.measured`). Apart from `applied`, which is the
   * rewrites Cloud applied itself. Absent when session issues are not read.
   */
  measured?: Fix[];
  stats: FixStats;
  /** The archived tools to build: their names are read with the open ones, not stored. */
  archivedAbilities?: readonly ArchivedFix[];
  /** Sources that could not be read; the rest still renders. */
  failed: FixSource[];
  /** Whether description rewrites can appear at all (Quality is on and on the plan). */
  rewritesOn: boolean;
  /** True only when a runtime fetched the overrides recently, so an applied rewrite reaches the agent. */
  overridesAdopted: boolean | null;
  /**
   * Set when proven fixes (`sessionIssues`) is on: effects show an icon per measure, a fix's Panel
   * shows its issues' traces and a shorter change. Absent otherwise.
   */
  provenOnly?: true;
}
