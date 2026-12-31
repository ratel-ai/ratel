import type { CardLook } from "@/lib/contracts/card-look";
import type { MetricForm } from "@/lib/contracts/query";
import type { MetricResult } from "@/lib/synthesis/metrics/query";
import type { StepKind } from "@/lib/synthesis/traces/v2/span-kind";
import type { AlertWindow } from "@/lib/views/alerts/types";
import type { DashboardRange } from "@/lib/views/dashboards/links";
import type { WidgetInput, WidgetResult } from "@/lib/views/dashboards/types";
import type { FixExample } from "@/lib/views/fix-tests/example";
import type { DiffRow } from "@/lib/views/prompt-edits/domain/edit";
import { acceptWords, operationLabel, saysOnlyPlace } from "./card-buttons";
import type { NeedsYouCard } from "./needs-you";

/**
 * The evidence of a card: the right half, beside its message. `cardEvidence` picks what it shows
 * from what the card holds, the first of this order: a widget, a fix, trace ids, an eval, a call
 * that makes an alert, a scorer or a dashboard, the facts, the reason, any other call. Some of
 * them are read from the project (`reads`), after the message shows: `CardEvidenceData` is that
 * read's answer (`lib/agents/cards/evidence.ts`). A read that failed falls back to what the card
 * itself says. Pure, client-safe.
 */

/** The rows of a list of facts, and the ones under a body that has its own drawing. */
const FACTS = 5;
const FACTS_UNDER = 2;
/** The steps of a run that a card draws. */
export const RUN_STEPS = 6;

export type EvidenceBody =
  | { kind: "chart" }
  | { kind: "fix"; fixId: string }
  | { kind: "run"; traceId: string }
  | { kind: "runs"; traceIds: string[] }
  | { kind: "eval"; evalId: string; runId?: string }
  | { kind: "alert" }
  | { kind: "facts" }
  | { kind: "reason" }
  | { kind: "change"; rows: { label: string; value: string }[] }
  /** The read failed, and the card holds nothing else to show. */
  | { kind: "unread" };

export type EvidencePlan = {
  body: EvidenceBody;
  /** The header's words, before and without the read. */
  title: string;
  /** The body needs a read of the project; it shows a skeleton until then. */
  reads: boolean;
  facts: NeedsYouCard["evidence"];
  moreFacts: number;
};

export type CardEvidenceInput = Pick<
  NeedsYouCard,
  "status" | "kind" | "why" | "evidence" | "visual" | "action"
>;

/** What the project's data says of a card, for the bodies that are read. */
export type CardEvidenceData =
  | { kind: "chart"; widget: WidgetInput; result: WidgetResult; range: DashboardRange }
  | {
      kind: "fix";
      title: string;
      /** "v3 → candidate"; null for a change with no versions. */
      versions: string | null;
      /** The changed lines, cut to a card; null when the change is not a text. */
      lines: DiffRow[] | null;
      /** What to change, in sentences, for a change that is not a text. */
      changes: string[];
      more: number;
      /**
       * The same lines for the deck: a long one cut around what changes in it, with the line before
       * the change and the one after it. Null when the change is not a text.
       */
      excerpt: DiffRow[] | null;
      /** One case that the fix changes, for the deck only; null with no test, or when it failed to read. */
      example: EvidenceExample | null;
    }
  | {
      kind: "run";
      run: EvidenceRun;
      steps: EvidenceStep[];
      moreSteps: number;
      /** Where the time went, of every step of the run; null when no step has a time. */
      slowest: { name: string; durationMs: number } | null;
    }
  | { kind: "runs"; runs: EvidenceRun[] }
  | {
      kind: "eval";
      name: string;
      href: string;
      at: string;
      running: boolean;
      /** The share of passed checks, 0 to 1; null when nothing was scored. */
      score: number | null;
      counts: { pass: number; fail: number; invalid: number; open: number };
      /** What `counts` counts: a case has one trial, or several. */
      unit: "case" | "trial";
      scorers: { name: string; pass: number; rated: number }[];
    }
  | {
      kind: "alert";
      name: string;
      /** "Latency p95 is above 2 s over 5 minutes". */
      rule: string;
      threshold: number;
      /** The alert fires under the threshold, not over it. */
      below: boolean;
      /** The time that one check of the alert reads. */
      windowMinutes: AlertWindow;
      /** Its metric over the last 7 days; null for a query with no chart, or one that failed. */
      chart: {
        form: MetricForm;
        result: MetricResult;
        /** The time that `result` covers, to the ms. */
        since: string;
        until: string;
      } | null;
    };

/** One ask of the test, and the answer to it now and with the fix. */
export type EvidenceExample = Pick<
  FixExample,
  "change" | "input" | "current" | "candidate" | "withheld"
>;

export type EvidenceRun = {
  traceId: string;
  title: string;
  startedAt: string;
  durationMs: number;
  /** Null when a model call of the run has no price. */
  costUsd: number | null;
  failed: boolean;
  /** The steps that failed, also in a run that ended well. */
  errors: number;
  /** Still open, or its root never arrived. */
  incomplete: boolean;
};

export type EvidenceStep = {
  id: string;
  name: string;
  kind: StepKind;
  failed: boolean;
  depth: number;
  durationMs: number;
  offsetRatio: number;
  durationRatio: number;
};

/** The calls whose rule is the evidence: they make a thing that watches the agent. */
const RULES = new Set(["change_scorer", "change_dashboard"]);

export function cardEvidence(
  card: CardEvidenceInput,
  {
    read = "wanted",
    look = "plain",
  }: {
    read?: "wanted" | "failed";
    /** In the `deck`, an alert whose query can give a chart comes before all the others. */
    look?: CardLook;
  } = {},
): EvidencePlan | null {
  const wanted = readBody(card, look);
  if (wanted && read === "wanted") return plan(card, wanted.body, wanted.title, true);
  if (card.action && RULES.has(card.action.operationId)) return change(card, card.action);
  if (card.evidence.length > 0) return plan(card, { kind: "facts" }, "What I found");
  if (card.why) return plan(card, { kind: "reason" }, "Why it matters");
  if (card.action) return change(card, card.action);
  return wanted ? plan(card, { kind: "unread" }, wanted.title) : null;
}

/**
 * The line under the evidence: where the result of an accept goes, or what happens next
 * (`acceptWords`, as the button's words); null when there is nothing to accept or to add. The deck
 * leaves out where the result goes: the page says it after the accept, with a link.
 */
export function acceptLine(
  { status, action }: Pick<CardEvidenceInput, "status" | "action">,
  look: CardLook = "plain",
): string | null {
  if (status !== "open" || !action) return null;
  const words = acceptWords(action);
  return look === "deck" && saysOnlyPlace(words) ? null : words.next;
}

/** The longest step that has none under it: a parent holds the time of its children. */
export function slowestStep(rows: readonly EvidenceStep[]): EvidenceStep | null {
  return rows.reduce<EvidenceStep | null>((top, row, index) => {
    const next = rows[index + 1];
    const leaf = index > 0 && (!next || next.depth <= row.depth);
    return leaf && row.durationMs > (top?.durationMs ?? 0) ? row : top;
  }, null);
}

/** The steps of a run that fit a card: the root, the failed ones, then the longest, as they ran. */
export function runSteps(
  rows: readonly EvidenceStep[],
  limit: number = RUN_STEPS,
): { steps: EvidenceStep[]; more: number } {
  const rank = (row: EvidenceStep, index: number) =>
    index === 0 ? Number.POSITIVE_INFINITY : row.failed ? Number.MAX_VALUE : row.durationMs;
  const kept = new Set(
    rows
      .map((row, index) => ({ index, rank: rank(row, index) }))
      .sort((a, b) => (b.rank === a.rank ? a.index - b.index : b.rank - a.rank))
      .slice(0, limit)
      .map(({ index }) => index),
  );
  return {
    steps: rows.filter((_, index) => kept.has(index)),
    more: Math.max(0, rows.length - limit),
  };
}

/** The selection of the metric form in a query that a card holds; null for a text alone. */
export function formOf(query: unknown): { measures: unknown[]; dimensions: unknown[] } | null {
  const form = isRecord(query) ? (query.kind === "metric" ? query : query.form) : null;
  if (!isRecord(form) || !Array.isArray(form.measures)) return null;
  const { measures, dimensions } = form;
  return { measures, dimensions: Array.isArray(dimensions) ? dimensions : [] };
}

/** What an alert's call watches, as the card holds it: the measure of its query, and its limit. */
export function alertOf({ action }: Pick<CardEvidenceInput, "action">): {
  name: string | null;
  /** Null for a query with no selection of the metric form: it gives one number, and no chart. */
  measure: string | null;
  threshold: number | null;
  below: boolean;
} | null {
  // An alert that goes away has no rule to show.
  if (action?.operationId !== "change_alert" || !isRecord(action.params.alert)) return null;
  const { name, query, threshold, operator } = action.params.alert;
  const [first] = formOf(query)?.measures ?? [];
  return {
    name: typeof name === "string" && name ? name : null,
    measure: isRecord(first) && typeof first.measure === "string" ? first.measure : null,
    threshold: typeof threshold === "number" ? threshold : null,
    below: operator === "below",
  };
}

function readBody(
  card: CardEvidenceInput,
  look: CardLook,
): { body: EvidenceBody; title: string } | null {
  const alert = alertOf(card);
  const rule = { body: { kind: "alert" }, title: alert?.name ?? "Alert" } as const;
  if (look === "deck" && alert?.measure) return rule;
  const of = <T extends NonNullable<NeedsYouCard["visual"]>[number]["type"]>(type: T) =>
    card.visual?.find(
      (item): item is Extract<NonNullable<NeedsYouCard["visual"]>[number], { type: T }> =>
        item.type === type,
    );
  const widget = of("widget");
  if (widget) {
    const { title } = widget.definition;
    return { body: { kind: "chart" }, title: typeof title === "string" && title ? title : "Chart" };
  }
  const fix = of("fix");
  if (fix) return { body: { kind: "fix", fixId: fix.fixId }, title: "Proposed change" };
  const traceIds = [...new Set(of("traces")?.traceIds ?? [])];
  const [traceId] = traceIds;
  if (traceId) {
    return traceIds.length === 1
      ? { body: { kind: "run", traceId }, title: "The run" }
      : { body: { kind: "runs", traceIds }, title: `${traceIds.length} runs` };
  }
  const run = of("eval");
  if (run) {
    const { evalId, runId } = run;
    return {
      body: { kind: "eval", evalId, ...(runId ? { runId } : {}) },
      title: "Eval result",
    };
  }
  return alert ? rule : null;
}

function change(card: CardEvidenceInput, action: NonNullable<CardEvidenceInput["action"]>) {
  return plan(card, { kind: "change", rows: changeRows(action.params) }, "What changes");
}

function plan(
  card: CardEvidenceInput,
  body: EvidenceBody,
  title: string,
  reads = false,
): EvidencePlan {
  const shown = card.evidence.slice(0, body.kind === "facts" ? FACTS : FACTS_UNDER);
  return { body, title, reads, facts: shown, moreFacts: card.evidence.length - shown.length };
}

/** A call's params as rows for a person: its own values, one level into its object, no ids of the engine. */
function changeRows(params: Record<string, unknown>): { label: string; value: string }[] {
  const rows = Object.entries(params).flatMap(([key, value]) =>
    key === "action" || key === "projectId"
      ? []
      : isRecord(value)
        ? Object.entries(value).flatMap(row)
        : row([key, value]),
  );
  return rows.slice(0, FACTS);
}

function row([key, value]: [string, unknown]): { label: string; value: string }[] {
  const text = Array.isArray(value)
    ? value.every((item) => typeof item !== "object")
      ? value.join(", ")
      : ""
    : typeof value === "string" || typeof value === "number" || typeof value === "boolean"
      ? String(value)
      : "";
  const label = operationLabel(key.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase());
  return text ? [{ label, value: text }] : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
