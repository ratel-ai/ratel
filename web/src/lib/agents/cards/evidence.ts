import type { CardLook } from "@/lib/contracts/card-look";
import type { FixExample } from "@/lib/views/fix-tests/example";
import type { FixTestView } from "@/lib/views/fix-tests/facts";
import type { Fix } from "@/lib/views/fixes/types";
import {
  type CardEvidenceData,
  type CardEvidenceInput,
  cardEvidence,
  type EvidenceExample,
  type EvidenceRun,
  type EvidenceStep,
  runSteps,
  slowestStep,
} from "@/lib/views/home/card-evidence";
import { type DiffRow, diffLines } from "@/lib/views/prompt-edits/domain/edit";
import { type CardActionDeps, readAgentCard } from "./actions";

/**
 * What the project's data says of one card, for the right half of the card (`cardEvidence` picks
 * the body): the numbers of its widget, the changed lines of its fix, its runs, its eval, or the
 * rule and the metric of the alert it would make. Only for a member who sees the card. Each read
 * takes the project of that check, so a card that names something of another project shows nothing
 * of it.
 */
export interface CardEvidenceReads {
  chart(projectId: string, definition: unknown): Promise<Data<"chart"> | null>;
  /** An open fix of the project by its id or an alias. */
  fix(projectId: string, fixId: string): Promise<Fix | null>;
  /** One case that the test of the fix changes. Only the deck asks for it. */
  example?(projectId: string, fix: Fix): Promise<FixExample | null>;
  /** The runs of the project among these ids, in any order. */
  runs(projectId: string, traceIds: readonly string[]): Promise<EvidenceRun[]>;
  steps(projectId: string, traceId: string): Promise<EvidenceStep[]>;
  eval(projectId: string, evalId: string, runId?: string): Promise<Data<"eval"> | null>;
  alert(projectId: string, alert: unknown): Promise<Data<"alert"> | null>;
}

/** The changed lines of a fix that a card shows; the fix's panel has them all. */
export const CHANGED_LINES = 4;
const CHANGES = 2;
/** The characters of a line, an ask and an answer that the deck shows. */
const EXCERPT_CHARS = 160;
const ASK_CHARS = 160;
const ANSWER_CHARS = 260;
/** What stays of a long line before the first word that changes. */
const LEAD_CHARS = 36;

/** The evidence of one card for the signed-in member; an error when they do not see the card. */
export async function agentCardEvidence(
  raw: unknown,
  deps: CardActionDeps,
  reads: CardEvidenceReads,
  look?: CardLook,
): Promise<{ ok: true; evidence: CardEvidenceData | null } | { ok: false; error: string }> {
  const read = await readAgentCard(raw, deps);
  if (!read.ok) return read;
  const evidence = await readCardEvidence(read.card.projectId, read.card, reads, look);
  return { ok: true, evidence };
}

/**
 * Null when the card needs no read, or when what it names is not there: the card then shows what
 * it says itself.
 */
export async function readCardEvidence(
  projectId: string,
  card: CardEvidenceInput,
  reads: CardEvidenceReads,
  /** The look of the card: it says which body the card shows. */
  look?: CardLook,
): Promise<CardEvidenceData | null> {
  const body = cardEvidence(card, { look })?.body;
  switch (body?.kind) {
    case "chart": {
      const widget = card.visual?.find((item) => item.type === "widget");
      return widget?.type === "widget" ? reads.chart(projectId, widget.definition) : null;
    }
    case "fix": {
      const fix = await reads.fix(projectId, body.fixId);
      const change = fix && changeOf(fix);
      if (!change) return null;
      // The example is one more look at the change: without it the card still shows the change.
      const example =
        look === "deck" ? await reads.example?.(projectId, fix).catch(() => null) : null;
      return { ...change, example: example ? exampleOf(example) : null };
    }
    case "run": {
      const [[run], steps] = await Promise.all([
        reads.runs(projectId, [body.traceId]),
        reads.steps(projectId, body.traceId),
      ]);
      if (!run || steps.length === 0) return null;
      const shown = runSteps(steps);
      const slowest = slowestStep(steps);
      return {
        kind: "run",
        run,
        steps: shown.steps,
        moreSteps: shown.more,
        slowest: slowest && { name: slowest.name, durationMs: slowest.durationMs },
      };
    }
    case "runs": {
      const runs = await reads.runs(projectId, body.traceIds);
      if (runs.length === 0) return null;
      // The agent's order: it says which run matters most.
      const place = new Map(body.traceIds.map((id, index) => [id, index]));
      return {
        kind: "runs",
        runs: runs.sort((a, b) => (place.get(a.traceId) ?? 0) - (place.get(b.traceId) ?? 0)),
      };
    }
    case "eval":
      return reads.eval(projectId, body.evalId, body.runId);
    case "alert":
      return reads.alert(projectId, card.action?.params.alert);
    default:
      return null;
  }
}

/** One case that the test of a prompt edit changes; null for a fix with no test, or no panel. */
export async function fixExample(
  projectId: string,
  fix: Fix,
  deps: {
    /** The switch of the fix's panel, for the person who looks. */
    enabled(): Promise<boolean>;
    test(): Promise<FixTestView | null>;
    example(projectId: string, test: FixTestView): Promise<FixExample | null>;
  },
): Promise<FixExample | null> {
  if (fix.detail.source !== "prompt" || !(await deps.enabled())) return null;
  const test = await deps.test();
  return test && deps.example(projectId, test);
}

/** A fix's change as a card shows it: the lines that move, or what to change in sentences. */
export function changeOf(fix: Pick<Fix, "short" | "detail">): Data<"fix"> | null {
  const { detail } = fix;
  if (detail.source === "prompt") {
    if (!detail.candidateText) return null;
    const rows = diffLines(detail.baseText, detail.candidateText).filter(
      ({ text }) => text.trim() !== "",
    );
    const changed = rows.filter(({ type }) => type !== "same");
    return {
      kind: "fix",
      title: detail.promptName,
      versions: `${detail.baseLabel} → ${detail.publishedVersion ? detail.candidateLabel : "candidate"}`,
      ...cut(changed),
      changes: [],
      excerpt: excerptOf(rows),
      example: null,
    };
  }
  if (detail.source === "rewrite") {
    const { spans, toolName, change } = detail.row;
    const side = (dropped: "added" | "removed") =>
      spans
        .filter(({ op }) => op !== dropped)
        .map(({ text }) => text)
        .join("")
        .trim();
    const before = side("added");
    const rows: DiffRow[] = [
      ...(before && change === "rewrites" ? [{ type: "del" as const, text: before }] : []),
      { type: "add", text: side("removed") },
    ];
    return {
      kind: "fix",
      title: toolName,
      versions: null,
      ...cut(rows),
      changes: [],
      excerpt: excerptOf(rows),
      example: null,
    };
  }
  const changes = sentencesOf(detail);
  if (changes.length === 0) return null;
  return {
    kind: "fix",
    title: fix.short,
    versions: null,
    lines: null,
    changes: changes.slice(0, CHANGES),
    more: Math.max(0, changes.length - CHANGES),
    excerpt: null,
    example: null,
  };
}

type Data<K extends CardEvidenceData["kind"]> = Extract<CardEvidenceData, { kind: K }>;

function cut(rows: readonly DiffRow[]): { lines: DiffRow[]; more: number } {
  return {
    lines: rows.slice(0, CHANGED_LINES),
    more: Math.max(0, rows.length - CHANGED_LINES),
  };
}

/** The lines that `cut` keeps, with the line before the first one and the line after the last one. */
function excerptOf(rows: readonly DiffRow[]): DiffRow[] {
  const changed = rows.flatMap((row, index) => (row.type === "same" ? [] : [index]));
  const shown = changed.slice(0, CHANGED_LINES);
  const [first, last] = [shown.at(0), shown.at(-1)];
  if (first === undefined || last === undefined) return [];
  const lines = shown.flatMap((index) => rows[index] ?? []);
  const removed = lines.filter(({ type }) => type === "del");
  const added = lines.filter(({ type }) => type === "add");
  // The n-th line that goes and the n-th one that comes are two versions of one line.
  const other = (line: DiffRow) =>
    line.type === "del" ? added[removed.indexOf(line)] : removed[added.indexOf(line)];
  const around = (index: number) => {
    const row = rows[index];
    return row?.type === "same" ? [{ ...row, text: shorten(row.text, EXCERPT_CHARS) }] : [];
  };
  return [
    ...around(first - 1),
    ...lines.map((line) => ({ ...line, text: aroundChange(line.text, other(line)?.text) })),
    ...around(last + 1),
  ];
}

/** A long line from a few words before the first one that `other` does not have. */
function aroundChange(text: string, other: string | undefined): string {
  if (text.length <= EXCERPT_CHARS || other === undefined) return shorten(text, EXCERPT_CHARS);
  let same = 0;
  while (same < text.length && text[same] === other[same]) same++;
  const from = same > LEAD_CHARS ? text.indexOf(" ", same - LEAD_CHARS) + 1 : 0;
  return from > 0 && from <= same
    ? `…${shorten(text.slice(from), EXCERPT_CHARS)}`
    : shorten(text, EXCERPT_CHARS);
}

/** Null when neither side has an answer: an ask alone does not show what the fix does. */
function exampleOf({ change, withheld, ...texts }: FixExample): EvidenceExample | null {
  if (!withheld && !texts.current && !texts.candidate) return null;
  const part = (text: string | null, max: number) => text && shorten(text, max);
  return {
    change,
    withheld,
    input: part(texts.input, ASK_CHARS),
    current: part(texts.current, ANSWER_CHARS),
    candidate: part(texts.candidate, ANSWER_CHARS),
  };
}

/** At most `max` characters and "…", on one line, cut between two words. */
function shorten(text: string, max: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= max) return line;
  const cut = line.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

function sentencesOf(
  detail: Exclude<Fix["detail"], { source: "prompt" } | { source: "rewrite" }>,
): string[] {
  switch (detail.source) {
    case "craft":
      return detail.change;
    case "hallucination":
      return [detail.change, ...detail.steps];
    case "session":
      return detail.suggestions?.length
        ? detail.suggestions.map(({ what }) => what)
        : detail.changes;
    default:
      return detail.changes;
  }
}
