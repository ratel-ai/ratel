import { createHash } from "node:crypto";
import { KIND_LABEL } from "@/lib/readings/trace-signals/hallucinations/kinds";
import { turnTracesHref, type WindowDays } from "@/lib/readings/trace-signals/view";
import type { CauseType } from "@/lib/views/health/hallucinations/fix-causes";
import { type FixRow, fixCount, fixWords } from "@/lib/views/health/hallucinations/fixes";
import { EVIDENCE_LABEL, strengthOf } from "./copy";
import type { FixKind } from "./kinds";
import type { FixEvidence, HallucinationDetail } from "./types";

/**
 * A hallucination's cause (`health/hallucinations/fixes.ts`) told as a fix of
 * Need you: a kind a person already filters by, a verb-first title, the change
 * step by step, and the conversations that prove it, which are its test. Pure.
 */

const KIND_OF_CAUSE: Readonly<Record<CauseType, FixKind>> = {
  mistyped_id: "check",
  wrong_record: "schema",
  wrong_value: "schema",
  lookup_first: "prerequisite",
  date_not_returned: "check",
  claim_after_error: "check",
  value_not_listed: "schema",
  other_name: "rename",
  other_action: "fail-clearly",
  missing_tool: "rename",
};

export interface HallucinationFixInput {
  rows: readonly FixRow[];
  windowDays: WindowDays;
}

export interface HallucinationFix {
  sourceId: string;
  kind: FixKind;
  title: string;
  why: string;
  /** Catalog ids of the tools the change touches; a name that is no tool is left out. */
  toolIds: string[];
  evidence: FixEvidence;
  prompt: string;
  /** A tool that writes ran for another action. */
  acted: boolean;
  sessions: number;
  detail: HallucinationDetail;
}

function toolsOf(row: FixRow): string[] {
  if (row.type === "missing_tool") return row.helper ? [row.helper] : [];
  if (row.type === "other_action")
    return row.swaps.flatMap(({ ran, closest }) => (closest ? [ran, closest] : [ran]));
  return row.helper ? [row.helper, row.tool] : [row.tool];
}

export function hallucinationFixes(
  projectId: string,
  { rows, windowDays }: HallucinationFixInput,
  /** The catalog's names, by id. */
  names: ReadonlyMap<string, string>,
): HallucinationFix[] {
  const idOf = new Map([...names].map(([id, name]) => [name, id]));
  return rows.map((row) => {
    const words = fixWords(row, windowDays);
    const strength = strengthOf(row.sessions);
    return {
      // The cause can hold a value from a conversation: the id is its digest.
      sourceId: createHash("sha256").update(row.key).digest("hex").slice(0, 16),
      kind: KIND_OF_CAUSE[row.type],
      title: words.action,
      why: `${words.title}. ${words.proof}`,
      toolIds: [...new Set(toolsOf(row).map((name) => idOf.get(name) ?? name))],
      evidence: { strength, label: EVIDENCE_LABEL[strength], detail: `Seen ${fixCount(row)}` },
      prompt: words.prompt,
      acted: row.acted,
      sessions: row.sessions,
      detail: {
        source: "hallucination",
        occurrences: row.occurrences,
        change: words.fix,
        steps: words.steps,
        test: words.test,
        cases: row.cases.map((one) => ({
          turnId: one.turnId,
          kind: KIND_LABEL[one.kind],
          ask: one.ask,
          got: one.got,
          want: one.want,
          href: turnTracesHref(projectId, one.turnId, one.eventId),
        })),
      },
    };
  });
}
