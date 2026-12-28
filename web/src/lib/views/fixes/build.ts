import { type TaskColorSlot, taskColors } from "@ratel/design-system/task-colors";
import { editionServiceName } from "@/lib/platform/app-config";
import { TOPIC_WINDOW_DAYS } from "@/lib/readings/topics/types";
import { isImportant } from "@/lib/readings/trace-problems/importance";
import { DEFAULT_PROBLEM_THRESHOLDS } from "@/lib/readings/trace-problems/thresholds";
import type { ProblemSeverity } from "@/lib/readings/trace-problems/types";
import {
  catalogIdentities,
  unknownToolStanding,
} from "@/lib/readings/trace-signals/signals/unknown-tool-standing";
import { agentHealthHref } from "@/lib/readings/trace-signals/view";
import type { NewToolTally } from "@/lib/views/eval-gate/types";
import {
  checkSentence,
  findingMark,
  INVESTIGATION_LINK,
  investigationHref,
} from "@/lib/views/health/issue-judge/shown";
import type { AgentFixRow } from "@/lib/views/health/issue-judge/store";
import {
  issueSessionHref,
  problemPeekHref,
  problemsHref,
} from "@/lib/views/health/session-issues/paths";
import { gainText, type IssueGain } from "@/lib/views/health/task-issues/gain";
import {
  ABILITY_AGENT_STEPS,
  type AbilityFixes,
  type AbilityFixInput,
  abilityFixId,
  abilityFixTitle,
  abilityIssueRef,
  abilityPrompt,
  abilitySuggestion,
} from "./ability-fixes";
import { causeFix } from "./cause-fixes";
import { type CatalogTool, catalogIndex, codeFreeFix } from "./code-free";
import {
  AGENT_INSTRUCTIONS_LABEL,
  agentInstructions,
  EVIDENCE_LABEL,
  fixShortTitle,
  fixTitle,
  issuePrompt,
  listOf,
  plural,
  productWords,
  skillGapPrompt,
  strengthOf,
  type TitleContext,
} from "./copy";
import { CHAIN_DRAFT_FIXES, craftOffered, searchesFact } from "./craft-proof";
import type { EffectChip, SuggestionRow } from "./crafter-types";
import { expectedEffect, expectedEffectNote } from "./expected-effect";
import { fixGroup } from "./groups";
import {
  HALLUCINATION_FIX,
  type HallucinationFix,
  type HallucinationFixInput,
  hallucinationFixes,
} from "./hallucination-fixes";
import { catalogToolHref, descriptionHref, issueHref, taskHref, topicHref } from "./href";
import {
  CRAFT_FIX_KIND,
  FIX_KIND_LABELS,
  FIX_KINDS,
  type FixKind,
  issueFixKind,
  knownIssueKind,
  resolvesIssue,
  routeFixKind,
} from "./kinds";
import { fixSavingsText } from "./period";
import type { DraftFixInput } from "./seams";
import { compareFixes, fixStats } from "./select";
import {
  EXPECTED_EFFECT_NOTE,
  type FixMeasured,
  type StoredWaste,
  sessionFixGain,
} from "./session-effect";
import {
  lastSeenNote,
  type SessionIssueInput,
  type SessionIssueLink,
  type SessionIssueWindow,
  sessionExamplesDays,
  sessionFixEvidence,
  sessionFixFigures,
  sessionFixRank,
  sessionFixTitles,
  sessionIssueFixKind,
  sessionIssueLink,
  sessionIssueProblem,
  sessionIssueWords,
} from "./session-issues";
import {
  type SessionSuggestion,
  type SuggestionContext,
  sessionFixPrompt,
  sessionSuggestion,
} from "./session-suggestions";
import {
  type IntentGapInput,
  type PublishedSkill,
  pickSkillGaps,
  SKILL_GAPS_SHOWN,
  type SkillGap,
} from "./skill-gaps";
import type {
  Fix,
  FixActions,
  FixDetail,
  FixEffect,
  FixEvidence,
  FixesModel,
  FixGain,
  FixIssueRef,
  FixSessionEvidence,
  FixSource,
  FixStatus,
  FixTaskRef,
  FixTopicRef,
  FixUsage,
  SessionIssueDetail,
} from "./types";

/**
 * Every source of fixes made into one list (`FixesModel`), with issues and fixes linked at
 * read time by what they are about.
 *
 * 1. Drafted fixes: Quality's rewrites (pending and applied) and the changes the tool crafter
 *    drafted (pending), each already told as a fix (`DraftFixInput`). A drafted rewrite of a
 *    tool Quality already rewrites is the same change: it becomes an alias of Quality's, which
 *    can be applied. A rewrite dismissed in Quality also hides the rewrites of that tool raised
 *    before it was dismissed.
 * 2. Issues: each one attaches to the drafted fixes that resolve it (the engine's own link
 *    first, `trace_signals.proposal_kind/_id`, else by subject, `resolvesIssue`). One that none
 *    resolves and that names a concrete change becomes a fix of its own, grouped with the other
 *    issues asking for the same change of the same thing.
 *    Skipping an issue here only costs it its fix: it stays on Agent health.
 *    Fixes are derived on every read, so nothing stored has to change.
 * 3. Each fix gets its subject (tools, the tasks that run them, the topics those serve), its
 *    why (the worst issue it resolves, else the source's own evidence), its effect, evidence,
 *    actions and rank.
 *
 * Pure: the loader reads, this decides. Nothing here knows a database.
 *
 * Owned (ADR-0004): upstream builds a draft's seed from the tool crafter's card here; in this
 * edition the crafter's filler tells the draft as a `DraftFixInput` before it arrives, so this
 * module never imports the crafter.
 */

/** A task (Agent health's mined set of tools), as read from the latest reading. */
export interface TaskInput {
  id: string;
  label: string;
  /** False when the label is only its tools in order: a title then names the tools instead. */
  named?: boolean;
  runs: number;
  /** Its core tools. */
  tools: readonly string[];
}

/** A topic (Intents) with the share of its turns that ran each tool and each task. */
export interface TopicInput {
  id: string;
  label: string;
  turns: number;
  toolShares: Readonly<Record<string, number>>;
  taskShares: Readonly<Record<string, number>>;
}

/** One of Quality's rewrites, shaped as Quality shows it. */
export interface RewriteInput {
  row: SuggestionRow;
  /** How the right answer of its missed searches was known: the agent ran it, or a judge read the ask. */
  howWeKnow: "seen" | "judged" | null;
  /** ISO time the rewrite was proposed, for `Fix.foundAt`; absent reads as unknown. */
  createdAt?: string | null;
}

/** One open issue of Agent health, told in its own words. */
export interface IssueInput {
  id: string;
  kind: string;
  /** The route the detector stored, or null. */
  route: string | null;
  subjectKind: string;
  subjectKey: string;
  /** The catalog tools it names, in claim order. */
  toolIds: string[];
  /** The task it is about (`subject_kind = workflow`). */
  taskId: string | null;
  /** The topic it is about, for kinds read per topic. */
  topicId: string | null;
  title: string;
  claim: string;
  cost: string;
  /** The raw counts behind its figure: "509 lists · 3 picks". */
  figureRaw: string;
  /** Its headline figure as Agent health shows it ("41%", "of lists"); null when it has none. */
  figure?: { display: string; caption: string } | null;
  /** Its "What to do" sentence. */
  fix: string;
  caveat: string | null;
  severity: number;
  impact: number;
  n: number;
  totalTurns: number;
  metrics: Readonly<Record<string, unknown>>;
  /** The engine's own link to a drafted fix, when it wrote one. */
  proposal: { kind: string; id: string } | null;
  firstSeenAt: string;
}

export interface FixesInput {
  projectId: string;
  names: ReadonlyMap<string, string>;
  /** Null when rewrites are off for the project (quality not landed, or not in the limits). */
  rewrites: readonly RewriteInput[] | null;
  /** Tools whose rewrite was dismissed, and when. */
  dismissedRewrites?: readonly { toolId: string; at: string }[];
  /** Pending drafted changes, each already told as a fix. */
  drafts: readonly DraftFixInput[];
  /** Open issues, already cut to what the limits show. */
  issues: readonly IssueInput[];
  tasks: readonly TaskInput[];
  /** Each task's measured usage and its measurement window. */
  taskUsage?: ReadonlyMap<string, FixUsage>;
  topics: readonly TopicInput[];
  /** Each live intent's stored tool pattern with its name, for skill gaps; absent or null reads none. */
  intents?: readonly IntentGapInput[] | null;
  /** The published skills, for what already covers an intent. */
  skills?: readonly PublishedSkill[];
  /** Days the intents' numbers cover, for the words of a skill gap. */
  intentWindowDays?: number;
  overridesAdopted: boolean | null;
  failed?: readonly FixSource[];
  /**
   * Tools with ok calls the stored metrics of their `unknown_tool` may not show
   * (`unknown-tool-standing.ts`). A tool these, its metrics or the catalog vouch
   * for is no tool to build.
   */
  succeededToolIds?: ReadonlySet<string>;
  /**
   * The open stored session issues (`sessionIssues`), the widest
   * first; absent or null reads none (the flag is off, or the read failed).
   */
  sessionIssues?: readonly SessionIssueInput[] | null;
  /**
   * Only fixes whose whole change is known without the customer's code
   * (`sessionIssues`): a session issue's fix read in its error's own words
   * (`code-free.ts`), a description rewrite that replays better for an open
   * issue (`craft-proof.ts`), and Quality's rewrites. No fix of its own for an
   * issue of Agent health, and no skill to write. Off, as before.
   */
  provenOnly?: boolean;
  /**
   * With `provenOnly`: Ratel's MCP setup page, absolute, named in a fix's instructions so a coding
   * agent can offer it; absent or null names the page without a link.
   */
  mcpSetupUrl?: string | null;
  /** The project's tool catalog, read only with `provenOnly`: what a schema or a description already says. */
  catalog?: readonly CatalogTool[];
  /**
   * What Session issues can show the reader (the plan's window, and now), so a
   * fix's link to its issue never asks for more; absent, each issue's link
   * keeps the window the signal run read.
   */
  sessionIssueWindow?: SessionIssueWindow | null;
  /**
   * Session issues whose fix a person marked applied, the newest first, each
   * with its before and since already read; absent or null lists none.
   */
  sessionApplied?: readonly AppliedSessionFixInput[] | null;
  /**
   * Open issues whose Project Agent finding passed its check and names a fix (`sessionIssueModel`),
   * the widest first; absent or null reads none. A rule's own fix for the same issue comes first.
   */
  agentFixes?: readonly AgentFixRow[] | null;
  /** What people ask for and the agent has no tool for, most tasks first; absent or null reads none. */
  abilities?: AbilityFixes | null;
  /** The causes the traces prove behind hallucinations (`hallucinationDetection`); absent or null reads none. */
  hallucinations?: HallucinationFixInput | null;
}

/** A session issue whose fix was marked applied, measured. */
export interface AppliedSessionFixInput {
  issue: SessionIssueInput;
  /** ISO time it was marked applied. */
  appliedAt: string;
  measured: FixMeasured;
}

/**
 * The values `trace_signals.proposal_kind` carries when the engine links an issue to the fix it
 * drafted for it (`proposal_id` is that row's id).
 */
export const PROPOSAL_KIND_SOURCE: Readonly<Record<string, Exclude<FixSource, "issue">>> = {
  tool_craft: "craft",
  match_quality: "rewrite",
};

const MAX_TASKS = 3;
const MAX_TOPICS = 3;

const sameSet = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && new Set([...a, ...b]).size === a.length;
/**
 * Fixes that make an intent's steps one thing to call (a skill, a merged or combined tool, a
 * lookup folded into the next call, a response that returns what the next call fetched), so a
 * skill for the same steps would say it twice.
 */
const SAME_STEPS_KINDS: ReadonlySet<FixKind> = new Set([
  "skill",
  "merge",
  "combine",
  "fold",
  "enrich",
]);
/** A topic is about a tool (or task) when at least this share of its turns ran it. */
export const TOPIC_SHARE = 0.5;

/**
 * Shown beside Apply when nothing has fetched the overrides recently (Quality's caveat). With an
 * edition the overrides are its ("Cloud overrides"); the open-source words name no product.
 */
export function notReachingRuntime(): string {
  const service = editionServiceName();
  const overrides = service ? `${service} overrides` : "overrides";
  return `Nothing has fetched this project's ${overrides} recently, so an applied rewrite may not reach your agent yet.`;
}

/** "Missed 12 searches", or the absence of any. */
function missedLabel(missed: number): string {
  return missed === 0 ? "No recorded miss" : `Missed ${plural(missed, "search", "searches")}`;
}

/** A fix before its issues, subject and rank are known. */
interface Seed {
  id: string;
  source: FixSource;
  sourceId: string;
  aliases: string[];
  kind: FixKind;
  status: FixStatus;
  toolIds: string[];
  taskIds: string[];
  topicIds: string[];
  /** The intent the fix was found in (`Fix.intent`), and its name when the source read it. */
  intentId: string | null;
  intentName: string | null;
  title: Omit<TitleContext, "tools" | "task" | "topic">;
  /** The source's own why, used when no issue is attached. */
  why: string;
  effect: FixEffect | null;
  gain: FixGain | null;
  evidence: FixEvidence | null;
  copy: { label: string; text: string } | null;
  apply: boolean;
  dismiss: boolean;
  revert: boolean;
  detail: FixDetail | null;
  /** A measured improvement: ranks first. */
  measured: boolean;
  /** Its replay came out worse: ranks last. */
  worse?: boolean;
  /** How often it applies, for ranking measured fixes. */
  score: number;
  appliedAt: string | null;
  /** When the source found it (`Fix.foundAt`); an issue's fix takes its issues' earliest. */
  foundAt: string | null;
  issues: IssueInput[];
  /** Issues the fix resolves that are not Agent health's own: the session issues, each linking to its Panel. */
  issueRefs?: FixIssueRef[];
  /** The title and its nameless form, when the source words them itself. */
  titles?: { title: string; short: string };
  /** For a fix that resolves an issue with no `IssueInput`: its severity is `score`, and this its size. */
  count?: number;
  /** What session issues add to a fix of another source. */
  session?: FixSessionEvidence;
  /** What the session issues of a session fix are expected to save together, each at its target: its expected effect. */
  waste?: StoredWaste;
  /** What a test on past runs proved of a tool to build (`Fix.toolTest`). */
  toolTest?: NewToolTally | null;
  recheck?: boolean;
}

export function buildFixes(raw: FixesInput): FixesModel {
  // The issues' sentences are Agent health's; Fixes says them in the product's nouns.
  const input: FixesInput = {
    ...raw,
    issues: raw.issues.map((issue) => ({
      ...issue,
      title: productWords(issue.title),
      claim: productWords(issue.claim),
      cost: productWords(issue.cost),
      fix: productWords(issue.fix),
      caveat: issue.caveat === null ? null : productWords(issue.caveat),
    })),
  };
  const name = (id: string) => input.names.get(id) ?? id;
  const dismissedAt = new Map<string, number>();
  for (const { toolId, at } of input.dismissedRewrites ?? []) {
    dismissedAt.set(toolId, Math.max(dismissedAt.get(toolId) ?? 0, Date.parse(at)));
  }
  /** A rewrite of `toolId` raised at `at` that a later dismissal hides. */
  const dismissedSince = (toolId: string, at: number) =>
    (dismissedAt.get(toolId) ?? -Infinity) >= at;

  // The pairs of tools a session issue shows chained, with its proof: what a drafted merge of the pair stands on.
  const chainedPairs = input.provenOnly
    ? (input.sessionIssues ?? [])
        .filter((issue) => issue.kind === "chained_calls" && causeFix(issue) !== null)
        .map((issue) => issue.toolIds)
    : [];

  // 1. Drafted fixes.
  const seeds: Seed[] = (input.rewrites ?? []).map((rewrite) =>
    rewriteSeed(rewrite, input.overridesAdopted),
  );
  const rewriteByTool = new Map(seeds.map((seed) => [seed.toolIds[0]!, seed]));
  // One drafted change per kind and tools, whichever rule drafted it: a second draft of the
  // same change (an intent's merge of a pair the project-wide merge names too) opens the first.
  const draftByKey = new Map<string, Seed>();
  for (const listed of input.drafts) {
    // Only a description rewrite that replays better, for an open issue that says the tool is not found (`craft-proof.ts`).
    if (input.provenOnly && !craftOffered(listed, input.issues, chainedPairs)) continue;
    // With proven fixes, what the replay did to the stored searches is one of its facts.
    const draft =
      input.provenOnly && listed.searches
        ? {
            ...listed,
            detail: {
              ...listed.detail,
              facts: [...listed.detail.facts, searchesFact(listed.searches)],
            },
          }
        : listed;
    if (draft.kind === "rewrite_tool") {
      const toolId = draft.toolIds[0];
      const same = toolId ? rewriteByTool.get(toolId) : undefined;
      if (same) {
        same.aliases.push(`craft:${draft.id}`);
        continue;
      }
      if (toolId && dismissedSince(toolId, Date.parse(draft.createdAt))) continue;
    }
    const seed = draftSeed(draft);
    const same = draftByKey.get(draft.key);
    if (same) {
      same.aliases.push(seed.id);
      if (same.intentId === null && seed.intentId !== null) {
        same.intentId = seed.intentId;
        same.topicIds.unshift(seed.intentId);
      }
      continue;
    }
    draftByKey.set(draft.key, seed);
    seeds.push(seed);
  }

  // 2. Issues: attach to the fixes that resolve them, or raise their own.
  const own = new Map<string, Seed>();
  const toolEvidence = {
    catalog: catalogIdentities(input.names),
    succeededToolIds: input.succeededToolIds ?? new Set<string>(),
  };
  for (const issue of input.issues) {
    const linked = issue.proposal ? linkedSeed(seeds, issue.proposal) : null;
    const resolvers = linked
      ? [linked]
      : seeds.filter((seed) =>
          resolvesIssue(
            { kind: seed.kind, toolIds: seed.toolIds, taskIds: seed.taskIds },
            {
              kind: issue.kind,
              subjectKind: issue.subjectKind,
              toolIds: issue.toolIds,
              taskId: issue.taskId,
            },
          ),
        );
    for (const seed of resolvers) seed.issues.push(issue);
    let toolIds = issue.toolIds;
    if (resolvers.length > 0) {
      // "Tools nobody uses" names many; what no drafted fix covers is still to do.
      if (linked || issue.subjectKind !== "project" || issue.toolIds.length < 2) continue;
      const covered = new Set(resolvers.flatMap((seed) => seed.toolIds));
      toolIds = issue.toolIds.filter((id) => !covered.has(id));
      if (toolIds.length === 0) continue;
    }
    // An issue on a task whose fix names one of its tools asks a change of that tool.
    if (
      typeof issue.metrics.fixTool === "string" &&
      issue.toolIds.includes(issue.metrics.fixTool)
    ) {
      toolIds = [issue.metrics.fixTool];
    }
    // An issue of Agent health names a change, but nothing in the traces shows that change working.
    if (input.provenOnly) continue;
    const kind = issueFixKind({ kind: issue.kind, route: issue.route, toolIds, fix: issue.fix });
    if (kind === null) continue;
    if (
      issue.kind === "unknown_tool" &&
      toolIds.length > 0 &&
      toolIds.every((id) => unknownToolStanding(id, issue.metrics, toolEvidence) !== "missing")
    )
      continue;
    if (
      kind === "rewrite" &&
      toolIds.some((id) => dismissedSince(id, Date.parse(issue.firstSeenAt)))
    )
      continue;
    // One change to the same tools is one fix, whichever tool or task raised it;
    // the tasks it helps are gathered on it.
    const key =
      toolIds.length > 0
        ? [kind, [...toolIds].sort().join("|"), issue.topicId ?? ""].join("~")
        : [kind, "", issue.taskId ?? "", issue.topicId ?? ""].join("~");
    const group = own.get(key);
    if (group) {
      group.issues.push(issue);
      if (issue.taskId && !group.taskIds.includes(issue.taskId)) group.taskIds.push(issue.taskId);
    } else own.set(key, issueSeed(issue, kind, toolIds, issue.toolIds.length - toolIds.length));
  }
  seeds.push(...own.values());

  // 2b. Intents no skill covers: a skill each, the busiest few. A fix already open that makes the
  // same steps one call (`SAME_STEPS_KINDS`) is the same change: it names the intent instead of a
  // second fix, and the skill comes back if that fix is dismissed.
  let gapsShown = 0;
  for (const gap of input.provenOnly
    ? []
    : pickSkillGaps(input.intents ?? [], input.skills ?? [], { max: Number.POSITIVE_INFINITY })) {
    const same = seeds.find(
      (seed) => SAME_STEPS_KINDS.has(seed.kind) && sameSet(seed.toolIds, gap.steps),
    );
    if (same) {
      if (same.intentId === null) {
        same.intentId = gap.topicId;
        same.intentName = gap.name;
        if (!same.topicIds.includes(gap.topicId)) same.topicIds.unshift(gap.topicId);
      }
      continue;
    }
    if (gapsShown >= SKILL_GAPS_SHOWN) continue;
    gapsShown += 1;
    seeds.push(skillGapSeed(gap, name, input.intentWindowDays ?? TOPIC_WINDOW_DAYS));
  }

  // 2c. Session issues that name a change: one fix per change and tools, the worst issue leading.
  // A fix already open for the same change (Agent health found the same retry) takes the issue instead.
  const sessionFixes = new Map<string, Seed>();
  const identities = new Map<string, string>();
  for (const [id, label] of input.names) {
    identities.set(label, label);
    identities.set(id, label);
  }
  const suggestionContext: SuggestionContext = {
    name,
    knownTool: (idOrName) => identities.get(idOrName) ?? null,
    // Without a catalog, whether a tool is the project's own is not known.
    owns: (toolId) => (identities.size > 0 ? identities.has(toolId) : null),
  };
  /** A suggestion joins a fix once: two issues that ask the same change say it one time. */
  const addSuggestion = (list: SessionSuggestion[], suggestion: SessionSuggestion) => {
    if (!list.some((known) => known.what === suggestion.what)) list.push(suggestion);
  };
  const catalog = input.catalog && input.catalog.length > 0 ? catalogIndex(input.catalog) : null;
  for (const issue of input.sessionIssues ?? []) {
    // An error listed to look at (`sessionIssues`): nothing names its cause, so nothing names a fix.
    if (issue.metrics.lookAt === true) continue;
    // Only a change that can be stated without the customer's code, for an issue large enough for a row of its own
    // (a stored issue stays open for two runs after it stops being listed). The rest stay issues, with their evidence.
    const codeFree =
      input.provenOnly && isImportant(sessionIssueProblem(issue), DEFAULT_PROBLEM_THRESHOLDS)
        ? codeFreeFix(issue, catalog, name)
        : null;
    if (input.provenOnly && !codeFree) continue;
    const kind = codeFree?.kind ?? sessionIssueFixKind(issue);
    if (kind === null) continue;
    // Limits often name no tool: an output limit, a run's limits and a page size stay apart by their issue.
    const key = [
      kind,
      [...issue.toolIds].sort().join("|"),
      ...(kind === "limit" ? [issue.kind] : []),
      // A model change is for one task: two tasks are two fixes.
      ...(kind === "model" ? [issue.subjectKey] : []),
    ].join("~");
    const link = sessionIssueLink(issue, input.sessionIssueWindow);
    const ref = sessionIssueRef(
      input.projectId,
      issue,
      link,
      input.provenOnly === true,
      sessionExamplesDays(issue, link, input.sessionIssueWindow),
    );
    const suggestion = codeFree?.suggestion ?? sessionSuggestion(issue, kind, suggestionContext);
    const same =
      sessionFixes.get(key) ??
      seeds.find(
        (seed) =>
          // A drafted merge, fold or combined chain of the same pair is the change two chained calls ask for.
          (seed.kind === kind ||
            (issue.kind === "chained_calls" && CHAIN_DRAFT_FIXES.has(seed.kind))) &&
          issue.toolIds.length > 0 &&
          sameSet(seed.toolIds, issue.toolIds),
      );
    if (same) {
      same.aliases.push(`session:${issue.id}`);
      same.issueRefs ??= [];
      same.issueRefs.push(ref);
      if (same.detail?.source === "session") {
        const change = sessionIssueWords(issue).change;
        if (!same.detail.changes.includes(change)) same.detail.changes.push(change);
        same.detail.suggestions ??= [];
        addSuggestion(same.detail.suggestions, suggestion);
        // Every call is counted under one issue, so what two issues waste adds up.
        same.waste = addWaste(
          same.waste,
          expectedEffect(sessionIssueProblem(issue), issue.waste).waste ?? undefined,
        );
        same.gain = sessionFixGain(same.waste, coveredDaysOf(issue));
        // Two issues, two targets: the note says what the sum assumes.
        same.effect = sessionEffect(same.gain);
      } else {
        // A fix another source opened: it keeps its own change, and gains what the sessions show.
        same.session ??= { figures: sessionFixFigures(issue), suggestions: [] };
        addSuggestion(same.session.suggestions, suggestion);
      }
      continue;
    }
    const seed = sessionIssueSeed(issue, kind, ref, link, name, suggestion);
    sessionFixes.set(key, seed);
  }
  seeds.push(...sessionFixes.values());

  // 2d. The Project Agent's checked fixes: one per issue, unless a rule's own fix already covers it.
  for (const row of input.agentFixes ?? []) {
    const id = `session:${row.rowId}`;
    if (seeds.some((seed) => seed.id === id || seed.aliases.includes(id))) continue;
    seeds.push(agentFixSeed(input.projectId, row));
  }

  // 2e. What people ask for and the agent has no tool for: a tool to build each.
  seeds.push(
    ...(input.abilities?.open ?? []).map((ability) => abilitySeed(input.projectId, ability)),
  );
  // 2f. Hallucinations whose cause the traces prove: one fix per cause.
  if (input.hallucinations)
    seeds.push(
      ...hallucinationFixes(input.projectId, input.hallucinations, input.names).map(
        hallucinationSeed,
      ),
    );

  // 3. Finish every fix and order the lists.
  const colors = taskColors(input.tasks.map((task) => ({ id: task.id, runs: task.runs })));
  const fixes = seeds.map((seed) => finish(seed, input, name, colors));
  // Session issues' fixes marked applied: each its own row with before and since, apart from the open list and its totals.
  const measured = (input.sessionApplied ?? []).flatMap((applied): Fix[] => {
    // A fix named from the cause is one only with proven fixes (`cause-fixes.ts`); the rest as before.
    const fromCause =
      input.provenOnly && sessionIssueFixKind(applied.issue) === null
        ? causeFix(applied.issue, name)
        : null;
    const kind = fromCause?.kind ?? sessionIssueFixKind(applied.issue);
    if (kind === null) return [];
    const link = sessionIssueLink(applied.issue, input.sessionIssueWindow);
    const seed = sessionIssueSeed(
      applied.issue,
      kind,
      sessionIssueRef(
        input.projectId,
        applied.issue,
        link,
        input.provenOnly === true,
        sessionExamplesDays(applied.issue, link, input.sessionIssueWindow),
      ),
      link,
      name,
      fromCause?.suggestion ?? sessionSuggestion(applied.issue, kind, suggestionContext),
    );
    return [
      finish(
        {
          ...seed,
          status: "applied",
          appliedAt: applied.appliedAt,
          dismiss: false,
          effect: null,
          gain: null,
          detail: { ...(seed.detail as SessionIssueDetail), measured: applied.measured },
        },
        input,
        name,
        colors,
      ),
    ];
  });
  // Tools that shipped: measured beside them, the newest first.
  for (const { input: ability, appliedAt, measured: read } of input.abilities?.applied ?? []) {
    const seed = abilitySeed(input.projectId, ability);
    measured.push(
      finish(
        {
          ...seed,
          status: "applied",
          appliedAt,
          dismiss: false,
          detail: { ...(seed.detail as SessionIssueDetail), measured: read },
        },
        input,
        name,
        colors,
      ),
    );
  }
  measured.sort((a, b) => (b.appliedAt ?? "").localeCompare(a.appliedAt ?? ""));
  const open = fixes
    .filter((fix) => fix.status === "open")
    .sort((a, b) => compareFixes(a, b, FIX_KINDS));
  const applied = fixes
    .filter((fix) => fix.status === "applied")
    .sort(
      (a, b) =>
        (b.appliedAt ?? "").localeCompare(a.appliedAt ?? "") || a.title.localeCompare(b.title),
    );
  return {
    projectId: input.projectId,
    open,
    applied,
    stats: fixStats(open, input.taskUsage),
    failed: [...(input.failed ?? [])],
    rewritesOn: input.rewrites !== null,
    overridesAdopted: input.overridesAdopted,
    ...(input.sessionApplied || measured.length > 0 ? { measured } : {}),
    ...(input.provenOnly ? { provenOnly: true } : {}),
  };
}

/** Two issues' waste as one: counts add, the shares too (each call is under one issue). */
function addWaste(a: StoredWaste | undefined, b: StoredWaste | undefined): StoredWaste | undefined {
  if (!a || !b) return a ?? b;
  return {
    share: Math.min(a.share + b.share, 1),
    calls: a.calls + b.calls,
    failedCalls: a.failedCalls + b.failedCalls,
    ms: a.ms + b.ms,
    bytes: a.bytes + b.bytes,
    tokens: a.tokens + b.tokens,
    tokensMeasured: a.tokensMeasured || b.tokensMeasured,
    usd: a.usd === null && b.usd === null ? null : (a.usd ?? 0) + (b.usd ?? 0),
  };
}

/** The days a stored issue's figures cover: the days its events span, at most the window the run read. */
function coveredDaysOf(issue: Pick<SessionIssueInput, "windowDays" | "metrics">): number {
  const covered = issue.metrics.coveredDays;
  return typeof covered === "number" && covered > 0
    ? Math.min(covered, issue.windowDays)
    : issue.windowDays;
}

/**
 * A session fix's expected effect: what its issue wastes today, in the share
 * its target removes (`expected-effect.ts`), with the target it assumes; without
 * a target, the most the change can save, if it ends the issue.
 */
function sessionEffect(
  gain: FixGain | null,
  detail: string = EXPECTED_EFFECT_NOTE,
): FixEffect | null {
  const value = fixSavingsText(gain);
  if (!value) return null;
  return { value, figure: value, unit: "", detail, tone: "good", basis: "runs", also: [] };
}

function linkedSeed(seeds: readonly Seed[], proposal: { kind: string; id: string }): Seed | null {
  const source = PROPOSAL_KIND_SOURCE[proposal.kind];
  if (!source) return null;
  return seeds.find((seed) => seed.source === source && seed.sourceId === proposal.id) ?? null;
}

/* - Sources ------------------------------------------------------------------ */

function rewriteSeed(
  { row, howWeKnow, createdAt }: RewriteInput,
  overridesAdopted: boolean | null,
): Seed {
  const tone =
    row.effect?.direction === "up" ? "good" : row.effect?.direction === "down" ? "bad" : "neutral";
  const pending = row.status === "pending";
  return {
    id: `rewrite:${row.id}`,
    source: "rewrite",
    sourceId: row.id,
    aliases: [],
    kind: "rewrite",
    status: pending ? "open" : "applied",
    toolIds: [row.toolId],
    taskIds: [],
    topicIds: [],
    intentId: null,
    intentName: null,
    title: {},
    why: `${missedLabel(row.missed)}${row.missed > 0 ? " where it was the right tool" : ""}.`,
    effect: null,
    gain: null,
    evidence: {
      strength: strengthOf(row.missed),
      label: EVIDENCE_LABEL[strengthOf(row.missed)],
      detail: [
        missedLabel(row.missed),
        howWeKnow === "seen" ? "Seen it run" : howWeKnow === "judged" ? "Judged" : null,
      ]
        .filter(Boolean)
        .join(" · "),
    },
    copy: { label: "Copy the new description", text: row.proposed },
    apply: pending,
    dismiss: pending,
    revert: !pending,
    detail: {
      source: "rewrite",
      row,
      caveat: pending && overridesAdopted !== true ? notReachingRuntime() : null,
    },
    measured: tone === "good",
    worse: tone === "bad",
    score: row.missed,
    appliedAt: row.appliedAt,
    foundAt: createdAt ?? null,
    issues: [],
  };
}

/**
 * The drafts count model round trips; Fixes says "model calls", the word its numbers use
 * everywhere (one round trip is one call to the model). Used by the crafter's filler when it
 * tells a draft as a fix.
 */
export function plainChip(chip: EffectChip): EffectChip {
  const plain = (text: string) =>
    text
      .replace(/round-trips/g, "model calls")
      .replace(/round-trip/g, "model call")
      .replace(/entry in every tool list/g, "tool in every list");
  return { ...chip, text: plain(chip.text), ...(chip.title ? { title: plain(chip.title) } : {}) };
}

/** The measured window savings, as plain text. */
function craftEffect(gain: FixGain | null): FixEffect | null {
  const value = fixSavingsText(gain);
  if (!value) return null;
  return { value, figure: value, unit: "", detail: null, tone: "good", basis: "runs", also: [] };
}

/** A drafted change, as its filler told it: the seed carries what the filler measured. */
function draftSeed(draft: DraftFixInput): Seed {
  return {
    id: `craft:${draft.id}`,
    source: "craft",
    sourceId: draft.id,
    aliases: [],
    kind: CRAFT_FIX_KIND[draft.kind],
    status: "open",
    toolIds: [...draft.toolIds],
    taskIds: [...draft.taskIds],
    topicIds: draft.intentId ? [draft.intentId] : [],
    intentId: draft.intentId,
    intentName: null,
    title: { ask: draft.ask },
    why: draft.why,
    effect: craftEffect(draft.gain),
    gain: draft.gain,
    evidence: draft.evidence,
    copy: draft.copy,
    apply: false,
    // A person can say no; the next analysis then keeps it from coming back.
    dismiss: true,
    revert: false,
    detail: draft.detail,
    measured: draft.measured,
    worse: draft.worse,
    score: draft.score,
    appliedAt: null,
    foundAt: draft.createdAt,
    issues: [],
  };
}

function issueSeed(issue: IssueInput, kind: FixKind, toolIds: string[], covered: number): Seed {
  const listed =
    typeof issue.metrics.dead === "number"
      ? issue.metrics.dead
      : typeof issue.metrics.tools === "number"
        ? issue.metrics.tools
        : null;
  const count =
    listed !== null && listed > issue.toolIds.length ? listed - covered : toolIds.length;
  const topK =
    typeof issue.metrics.suggestedTopK === "number" && typeof issue.metrics.medianTopK === "number"
      ? { from: Math.round(issue.metrics.medianTopK), to: Math.round(issue.metrics.suggestedTopK) }
      : null;
  // A kind this build only knows by its sentence is titled by that sentence.
  const sentence =
    !knownIssueKind(issue.kind) && routeFixKind(issue.route) === null ? issue.fix : null;
  return {
    id: `issue:${issue.id}`,
    source: "issue",
    sourceId: issue.id,
    aliases: [],
    kind,
    status: "open",
    toolIds,
    taskIds: issue.taskId ? [issue.taskId] : [],
    topicIds: issue.topicId ? [issue.topicId] : [],
    intentId: null,
    intentName: null,
    title: { count, topK, sentence },
    why: issue.claim,
    effect: null,
    gain: null,
    evidence: null,
    copy: null,
    apply: false,
    dismiss: false,
    revert: false,
    detail: null,
    measured: false,
    score: 0,
    appliedAt: null,
    foundAt: issue.firstSeenAt,
    issues: [issue],
  };
}

/** An intent no skill covers, as a skill to add: Copy prompt is its one action, nothing is drafted or stored. */
function skillGapSeed(gap: SkillGap, name: (id: string) => string, windowDays: number): Seed {
  const steps = gap.steps.map(name);
  const title = fixTitle("skill", { tools: steps, intent: gap.name });
  const strength = strengthOf(gap.runs);
  return {
    id: `intent:${gap.topicId}`,
    source: "intent",
    sourceId: gap.topicId,
    aliases: [],
    kind: "skill",
    status: "open",
    toolIds: [...gap.steps],
    taskIds: [],
    topicIds: [gap.topicId],
    intentId: gap.topicId,
    intentName: gap.name,
    title: { intent: gap.name },
    why: `In ${gap.runs} of ${plural(gap.turns, "ask", "asks")} the agent ran ${listOf(steps)}, with no skill used or offered.`,
    effect: null,
    gain: null,
    evidence: {
      strength,
      label: EVIDENCE_LABEL[strength],
      detail: `Seen ${plural(gap.runs, "time", "times")} in this window · No skill used`,
    },
    copy: {
      label: "Copy prompt",
      text: skillGapPrompt({
        title,
        intent: gap.name,
        turns: gap.turns,
        steps,
        runs: gap.runs,
        inOrder: gap.inOrder,
        windowDays,
      }),
    },
    apply: false,
    dismiss: false,
    revert: false,
    detail: {
      source: "intent",
      changes: [
        `Write a skill for ${gap.name} that runs ${listOf(steps)} in their usual order.`,
        "Publish it in Catalog › Skills, and say in its description when to use it.",
      ],
      steps: [...gap.steps],
      caveat: null,
    },
    measured: false,
    score: gap.runs,
    appliedAt: null,
    foundAt: null,
    issues: [],
  };
}

/**
 * A session issue as the issue a fix resolves: its kind in words, what
 * happened in numbers, and its Panel on Session issues, on a window the plan
 * allows. An issue last seen before that window opens the page with no Panel:
 * there would be nothing in it.
 */
/** Sessions a fix's Panel links to for one session issue, newest kept by the signal run first. */
const REF_SESSIONS = 5;

function sessionIssueRef(
  projectId: string,
  issue: SessionIssueInput,
  link: SessionIssueLink,
  /** Proven fixes (`sessionIssues`): name the sessions it was seen in, so the Panel shows its traces. */
  traces = false,
  /** The window those sessions open on: one that reaches the oldest of them. */
  sessionDays = link.days,
): FixIssueRef {
  const words = sessionIssueWords(issue);
  const problemId = `${issue.kind}:${issue.subjectKey}`;
  const sessions =
    traces && issue.exampleSessionIds && issue.exampleSessionIds.length > 0
      ? issue.exampleSessionIds.slice(0, REF_SESSIONS).map((id) => ({
          id,
          href: issueSessionHref(projectId, id, { issue: problemId, days: sessionDays }),
        }))
      : null;
  return {
    id: issue.id,
    kind: issue.kind,
    title: words.title,
    claim: words.claim,
    cost: "",
    figure: {
      display: Math.round(issue.sessions).toLocaleString("en-US"),
      caption: issue.sessions === 1 ? "session" : "sessions",
    },
    problemId,
    ...(sessions ? { sessions } : {}),
    href: link.onAgentHealth
      ? agentHealthHref(projectId, link.days)
      : link.visible
        ? problemPeekHref(projectId, { days: link.days }, `${issue.kind}:${issue.subjectKey}`)
        : problemsHref(projectId, { days: link.days }),
  };
}

/**
 * A session issue's own fix: the change in the issue's words, Copy prompt for
 * the customer's coding agent, and two decisions a person can make that the
 * stored row keeps (dismiss it, or mark the change as made).
 */
function sessionIssueSeed(
  issue: SessionIssueInput,
  kind: FixKind,
  ref: FixIssueRef,
  link: SessionIssueLink,
  name: (id: string) => string,
  suggestion: SessionSuggestion,
): Seed {
  const words = sessionIssueWords(issue);
  const rank = sessionFixRank(issue);
  const expected = expectedEffect(sessionIssueProblem(issue), issue.waste);
  const gain = sessionFixGain(expected.waste, coveredDaysOf(issue));
  return {
    id: `session:${issue.id}`,
    source: "session",
    sourceId: issue.id,
    aliases: [],
    kind,
    status: "open",
    toolIds: [...issue.toolIds],
    taskIds: [],
    topicIds: [],
    intentId: null,
    intentName: null,
    title: {},
    titles: sessionFixTitles(issue, kind, issue.toolIds.map(name)),
    why: words.claim,
    // What the issue wastes today, at most what the change saves. It ranks by the issue, as before: `measured` stays false.
    effect: sessionEffect(
      gain,
      `${expectedEffectNote(expected, EXPECTED_EFFECT_NOTE)}${expected.adds ? `; ${expected.adds.note.replace(/^./, (letter) => letter.toLowerCase()).replace(/\.$/, "")}` : ""}`,
    ),
    gain,
    ...(expected.waste ? { waste: expected.waste } : {}),
    evidence: sessionFixEvidence(issue),
    copy: null,
    apply: false,
    dismiss: true,
    revert: false,
    detail: {
      source: "session",
      changes: [words.change],
      caveat: link.visible ? null : lastSeenNote(issue, link.days),
      figures: sessionFixFigures(issue),
      suggestions: [suggestion],
    },
    measured: false,
    score: rank.score,
    count: rank.count,
    appliedAt: null,
    // For the release filter: when the issue was first seen.
    foundAt: new Date(issue.firstSeenAt).toISOString(),
    issues: [],
    issueRefs: [ref],
  };
}

const AGENT_FIX_SEVERITIES: readonly ProblemSeverity[] = ["high", "medium", "low"];

/** A Project Agent's fix (`agent_fix`): its change and steps, the cause it proved, and its investigation. */
function agentFixSeed(projectId: string, row: AgentFixRow): Seed {
  const { finding } = row;
  const severity = AGENT_FIX_SEVERITIES.find((value) => value === row.severity) ?? ("low" as const);
  const rank = sessionFixRank({ severity, sessions: row.sessions });
  const check = checkSentence(finding.counts);
  return {
    id: `session:${row.rowId}`,
    source: "session",
    sourceId: row.rowId,
    aliases: [],
    kind: "agent_fix",
    status: "open",
    // The row keeps no time of its own: the release filter reads it as unknown.
    foundAt: null,
    toolIds: [...row.toolIds],
    taskIds: [],
    topicIds: [],
    intentId: null,
    intentName: null,
    title: {},
    titles: { title: finding.fix.what, short: finding.fix.what },
    why: `${finding.cause} (${check}).`,
    effect: null,
    gain: null,
    evidence: sessionFixEvidence(row),
    copy: null,
    apply: false,
    dismiss: true,
    revert: false,
    detail: {
      source: "session",
      changes: [finding.fix.what, ...finding.fix.steps],
      caveat: null,
      figures: [
        { label: "Sessions", value: row.sessions.toLocaleString("en-US") },
        ...(row.calls > 0 ? [{ label: "Calls", value: row.calls.toLocaleString("en-US") }] : []),
      ],
      agent: {
        cause: finding.cause,
        check,
        mark: findingMark(finding),
        investigation: {
          label: INVESTIGATION_LINK,
          threadId: finding.agentThreadId,
          href: investigationHref(projectId, finding.agentThreadId),
        },
      },
    },
    measured: false,
    score: rank.score,
    count: rank.count,
    appliedAt: null,
    issues: [],
  };
}

/**
 * A missing ability's fix: a tool to build. It is worded as a session issue's fix is, so its Panel
 * and its instructions read the same. Shipping it is what marks it applied.
 */
function abilitySeed(projectId: string, input: AbilityFixInput): Seed {
  const { row } = input;
  const ref = abilityIssueRef(projectId, input);
  const title = abilityFixTitle(row);
  const rank = sessionFixRank({ severity: "medium", sessions: row.sessions });
  const prompt = abilityPrompt(input, ref.claim);
  const strength = strengthOf(row.sessions);
  return {
    id: abilityFixId(row.id),
    source: "ability",
    sourceId: row.id,
    aliases: [],
    kind: "build",
    status: "open",
    toolIds: [],
    taskIds: [],
    topicIds: [],
    intentId: null,
    intentName: null,
    title: {},
    titles: { title, short: title },
    why: ref.claim,
    effect: null,
    gain: null,
    evidence: {
      strength,
      label: EVIDENCE_LABEL[strength],
      detail: `Seen in ${plural(row.sessions, "session", "sessions")} · ${plural(row.tasks, "refused request", "refused requests")}`,
    },
    copy: prompt ? { label: "Copy prompt", text: prompt } : null,
    apply: false,
    dismiss: true,
    revert: false,
    toolTest: input.test ?? null,
    recheck: input.recheck ?? false,
    detail: {
      source: "session",
      changes: [row.suggestion.what],
      caveat: null,
      figures: [
        { label: "Sessions", value: row.sessions.toLocaleString("en-US") },
        { label: "Refused requests", value: row.tasks.toLocaleString("en-US") },
      ],
      suggestions: [abilitySuggestion(input)],
    },
    measured: false,
    score: rank.score,
    count: rank.count,
    appliedAt: null,
    foundAt: input.firstSeenAt,
    issues: [],
    issueRefs: [ref],
  };
}

/** A cause behind hallucinations, as the change that stops it: a prompt to copy, nothing stored. */
function hallucinationSeed(fix: HallucinationFix): Seed {
  // One that made a tool change data for another action comes first.
  const rank = sessionFixRank({ severity: fix.acted ? "high" : "medium", sessions: fix.sessions });
  return {
    id: `${HALLUCINATION_FIX}${fix.sourceId}`,
    source: "hallucination",
    sourceId: fix.sourceId,
    aliases: [],
    kind: fix.kind,
    status: "open",
    toolIds: [...fix.toolIds],
    taskIds: [],
    topicIds: [],
    intentId: null,
    intentName: null,
    title: {},
    titles: { title: fix.title, short: fix.title },
    why: fix.why,
    effect: fix.effect,
    gain: null,
    evidence: fix.evidence,
    copy: { label: "Copy prompt", text: fix.prompt },
    apply: false,
    dismiss: false,
    revert: false,
    detail: fix.detail,
    measured: false,
    score: rank.score,
    count: rank.count,
    appliedAt: null,
    foundAt: null,
    issues: [],
  };
}

/* - Finishing ---------------------------------------------------------------- */

/** The earliest of some ISO times, or null when none parses. */
function earliest(times: readonly string[]): string | null {
  const parsed = times.map((time) => Date.parse(time)).filter((time) => !Number.isNaN(time));
  return parsed.length > 0 ? new Date(Math.min(...parsed)).toISOString() : null;
}

function finish(
  seed: Seed,
  input: FixesInput,
  name: (id: string) => string,
  colors: ReadonlyMap<string, TaskColorSlot>,
): Fix {
  const { projectId } = input;
  const issues = [...seed.issues].sort((a, b) => b.severity - a.severity);
  const lead = issues[0] ?? null;
  const tools = seed.toolIds.map((id) => ({
    id,
    label: name(id),
    href: catalogToolHref(projectId, name(id)),
  }));
  const tasks = subjectTasks(seed, input.tasks, colors, projectId);
  const topics = subjectTopics(seed, tasks, input.topics, projectId);
  const namedTask =
    seed.taskIds.length > 0
      ? input.tasks.find((task) => task.id === seed.taskIds[0] && task.named !== false)
      : undefined;
  const explicitTask = namedTask?.label ?? null;
  const explicitTopic =
    seed.topicIds.length > 0
      ? (topics.find((topic) => topic.id === seed.topicIds[0])?.label ?? null)
      : null;
  const intentLabel = seed.intentId
    ? (input.topics.find((topic) => topic.id === seed.intentId)?.label ?? seed.intentName)
    : null;
  const intent =
    seed.intentId && intentLabel
      ? { id: seed.intentId, label: intentLabel, href: topicHref(projectId, seed.intentId) }
      : null;
  const titleContext = {
    ...seed.title,
    tools: tools.map((tool) => tool.label),
    task: explicitTask,
    topic: explicitTopic,
  };
  const title = seed.titles?.title ?? fixTitle(seed.kind, titleContext);
  const group = fixGroup(seed.kind);
  const issueRefs: FixIssueRef[] = [
    ...issues.map((issue) => ({
      id: issue.id,
      kind: issue.kind,
      title: issue.title,
      claim: issue.claim,
      cost: issue.cost,
      figure: issue.figure ?? null,
      href: issueHref(projectId, issue.id),
    })),
    ...(seed.issueRefs ?? []),
  ];
  const aliases = [
    ...seed.aliases,
    ...issues.map((issue) => `issue:${issue.id}`).filter((id) => id !== seed.id),
  ];
  const leadCount = lead ? (lead.totalTurns > 0 ? lead.totalTurns : lead.n) : 0;

  let detail = seed.detail;
  let copy = seed.copy;
  let evidence = seed.evidence;
  if (seed.source === "issue") {
    const changes = [...new Set(issues.map((issue) => issue.fix).filter((fix) => fix.length > 0))];
    detail = { source: "issue", changes, caveat: lead?.caveat ?? null };
    copy = {
      label: "Copy prompt",
      text: issuePrompt({
        title,
        issues,
        change: changes.join(" "),
        tools: tools.map((tool) => tool.label),
      }),
    };
    const strength = strengthOf(leadCount);
    evidence = lead ? { strength, label: EVIDENCE_LABEL[strength], detail: lead.figureRaw } : null;
  }
  // A tool to build with a drafted definition brings its own prompt.
  if (detail?.source === "session" && !copy) {
    const claims = (seed.issueRefs ?? []).map((ref) => ref.claim);
    copy = {
      label: "Copy prompt",
      text:
        detail.suggestions && detail.suggestions.length > 0
          ? sessionFixPrompt({
              title,
              claims,
              tools: tools.map((tool) => tool.label),
              suggestions: detail.suggestions,
            })
          : issuePrompt({
              title,
              issues: claims.map((claim) => ({ claim, cost: "" })),
              change: detail.changes.join(" "),
              tools: tools.map((tool) => tool.label),
            }),
    };
  }
  // Proven fixes: the prompt becomes instructions, with Ratel's ids and how to read the runs.
  // A hallucination's is whole already: its evidence, its steps and its test.
  if (input.provenOnly && copy && seed.source === "hallucination")
    copy = { ...copy, label: AGENT_INSTRUCTIONS_LABEL };
  else if (input.provenOnly && copy && seed.source !== "rewrite") {
    copy = {
      label: AGENT_INSTRUCTIONS_LABEL,
      text: agentInstructions(copy.text, {
        projectId,
        fixId: seed.id,
        evidence: evidence ? `${evidence.label}: ${evidence.detail}` : null,
        effect: fixSavingsText(seed.gain, "month"),
        sessionIds: [
          ...new Set(issueRefs.flatMap((ref) => (ref.sessions ?? []).map((session) => session.id))),
        ],
        issueIds: issues.map((issue) => issue.id),
        mcpSetupUrl: input.mcpSetupUrl ?? null,
        ...(seed.source === "ability" ? { steps: ABILITY_AGENT_STEPS } : {}),
      }),
    };
  }
  // A measured effect leads only on solid evidence: "+100 pts" on one search is not the biggest effect.
  const solid = evidence !== null && evidence.strength !== "early";
  // A session issue's own fix resolves an issue too, by its own severity and size.
  const stored = seed.source === "session";
  const ownIssue = stored || seed.source === "ability";
  const ranksAsIssue = ownIssue || seed.source === "hallucination";
  const tier = seed.worse
    ? 4
    : seed.measured && solid
      ? 0
      : issues.length > 0 || ranksAsIssue
        ? 1
        : seed.measured
          ? 2
          : 3;

  const actions: FixActions = {
    apply: seed.apply,
    dismiss: seed.dismiss,
    revert: seed.revert,
    ...(stored && seed.status === "open" ? { markApplied: true } : {}),
    ...(stored && seed.status === "applied" ? { reopen: true } : {}),
    catalogHref: tools.length === 1 ? tools[0]!.href : null,
    copy,
    descriptionHref:
      group === "descriptions"
        ? descriptionHref(
            projectId,
            seed.source === "rewrite"
              ? { rewriteId: seed.sourceId }
              : { toolId: seed.toolIds[0] ?? null },
          )
        : null,
  };
  return {
    id: seed.id,
    source: seed.source,
    sourceId: seed.sourceId,
    aliases,
    title,
    short: seed.titles?.short ?? fixShortTitle(seed.kind, titleContext),
    why: lead?.claim ?? seed.why,
    kind: seed.kind,
    kindLabel: FIX_KIND_LABELS[seed.kind],
    group,
    status: seed.status,
    subject: { tools, tasks, topics },
    ...(intent ? { intent } : {}),
    effect: seed.effect,
    gain: seed.gain,
    ...(seed.toolTest ? { toolTest: seed.toolTest } : {}),
    ...(seed.recheck ? { recheck: true as const } : {}),
    evidence,
    issues: issueRefs,
    actions,
    detail: detail!,
    rank: {
      tier,
      score: tier === 1 ? (lead?.severity ?? (ranksAsIssue ? seed.score : 0)) : seed.score,
      count: tier === 1 ? (lead ? leadCount : ranksAsIssue ? (seed.count ?? 0) : 0) : 0,
    },
    appliedAt: seed.appliedAt,
    ...(seed.session ? { session: seed.session } : {}),
    foundAt:
      seed.source === "issue" ? earliest(issues.map((issue) => issue.firstSeenAt)) : seed.foundAt,
  };
}

/** The tasks a fix touches: the one it names, then every task that runs all its tools, busiest first. */
function subjectTasks(
  seed: Seed,
  tasks: readonly TaskInput[],
  colors: ReadonlyMap<string, TaskColorSlot>,
  projectId: string,
): FixTaskRef[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const named = seed.taskIds
    .map((id) => byId.get(id))
    .filter((task): task is TaskInput => task !== undefined);
  const running =
    seed.toolIds.length > 0
      ? tasks
          .filter((task) => seed.toolIds.every((id) => task.tools.includes(id)))
          .sort((a, b) => b.runs - a.runs || (a.id < b.id ? -1 : 1))
      : [];
  const seen = new Set<string>();
  return [...named, ...running]
    .filter((task) => (seen.has(task.id) ? false : (seen.add(task.id), true)))
    .slice(0, MAX_TASKS)
    .map((task) => ({
      id: task.id,
      label: task.label,
      color: colors.get(task.id) ?? null,
      href: taskHref(projectId, task.id),
    }));
}

/** The topics a fix serves: the one it names, then those whose turns mostly run its tools or its tasks. */
function subjectTopics(
  seed: Seed,
  tasks: readonly FixTaskRef[],
  topics: readonly TopicInput[],
  projectId: string,
): FixTopicRef[] {
  const named = seed.topicIds
    .map((id) => topics.find((topic) => topic.id === id))
    .filter((topic): topic is TopicInput => topic !== undefined);
  const taskIds = tasks.map((task) => task.id);
  const served = topics
    .filter(
      (topic) =>
        (seed.toolIds.length > 0 &&
          seed.toolIds.every((id) => (topic.toolShares[id] ?? 0) >= TOPIC_SHARE)) ||
        taskIds.some((id) => (topic.taskShares[id] ?? 0) >= TOPIC_SHARE),
    )
    .sort((a, b) => b.turns - a.turns || (a.id < b.id ? -1 : 1));
  const seen = new Set<string>();
  return [...named, ...served]
    .filter((topic) => (seen.has(topic.id) ? false : (seen.add(topic.id), true)))
    .slice(0, MAX_TOPICS)
    .map((topic) => ({ id: topic.id, label: topic.label, href: topicHref(projectId, topic.id) }));
}
