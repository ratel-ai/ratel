import type { CardLook } from "@/lib/contracts/card-look";
import type { Fix } from "@/lib/views/fixes/types";
import {
  type CardEvidenceData,
  type CardEvidenceInput,
  cardEvidence,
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
  /** The runs of the project among these ids, in any order. */
  runs(projectId: string, traceIds: readonly string[]): Promise<EvidenceRun[]>;
  steps(projectId: string, traceId: string): Promise<EvidenceStep[]>;
  eval(projectId: string, evalId: string, runId?: string): Promise<Data<"eval"> | null>;
  alert(projectId: string, alert: unknown): Promise<Data<"alert"> | null>;
}

/** The changed lines of a fix that a card shows; the fix's panel has them all. */
export const CHANGED_LINES = 4;
const CHANGES = 2;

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
      return fix ? changeOf(fix) : null;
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

/** A fix's change as a card shows it: the lines that move, or what to change in sentences. */
export function changeOf(fix: Pick<Fix, "short" | "detail">): Data<"fix"> | null {
  const { detail } = fix;
  if (detail.source === "prompt") {
    if (!detail.candidateText) return null;
    const changed = diffLines(detail.baseText, detail.candidateText).filter(
      ({ type, text }) => type !== "same" && text.trim() !== "",
    );
    return {
      kind: "fix",
      title: detail.promptName,
      versions: `${detail.baseLabel} → ${detail.publishedVersion ? detail.candidateLabel : "candidate"}`,
      ...cut(changed),
      changes: [],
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
    return {
      kind: "fix",
      title: toolName,
      versions: null,
      ...cut([
        ...(before && change === "rewrites" ? [{ type: "del" as const, text: before }] : []),
        { type: "add" as const, text: side("removed") },
      ]),
      changes: [],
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
  };
}

type Data<K extends CardEvidenceData["kind"]> = Extract<CardEvidenceData, { kind: K }>;

function cut(rows: readonly DiffRow[]): { lines: DiffRow[]; more: number } {
  return {
    lines: rows.slice(0, CHANGED_LINES),
    more: Math.max(0, rows.length - CHANGED_LINES),
  };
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
