import { KIND_LABEL } from "@/lib/readings/trace-signals/hallucinations/kinds";
import { turnTracesHref, type WindowDays } from "@/lib/readings/trace-signals/view";
import type { CauseType } from "@/lib/views/health/hallucinations/fix-causes";
import { type FixRow, fixCount, fixWords } from "@/lib/views/health/hallucinations/fixes";
import { EVIDENCE_LABEL, strengthOf } from "./copy";
import type { FixKind } from "./kinds";
import type { Fix, FixEffect, FixEvidence, HallucinationDetail } from "./types";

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
  id_not_returned: "check",
  claim_after_error: "check",
  value_not_listed: "schema",
  other_name: "rename",
  other_action: "fail-clearly",
  missing_tool: "rename",
};

/** Its id on Need you and in the MCP tools starts with this, then its cause. */
export const HALLUCINATION_FIX = "hallucination:";
export const isHallucinationFix = (fixId: string): boolean => fixId.startsWith(HALLUCINATION_FIX);

export interface HallucinationFixInput {
  rows: readonly FixRow[];
  /** The hallucinations the causes were read from, with or without one. */
  found: number;
  /** The window holds more: only its newest were read. */
  capped: boolean;
  windowDays: WindowDays;
}

export interface HallucinationFix {
  sourceId: string;
  kind: FixKind;
  title: string;
  why: string;
  /** The tools the change touches: by catalog id, or by the name in the traces where the catalog has none. */
  toolIds: string[];
  effect: FixEffect;
  evidence: FixEvidence;
  prompt: string;
  /** A tool that writes ran for another action. */
  acted: boolean;
  sessions: number;
  detail: HallucinationDetail;
}

/** The tools to change; for a tool that doesn't exist, the one the agent went on with. */
const toolsOf = (row: FixRow): string[] =>
  row.places.flatMap(({ tool, helper }) =>
    row.type !== "missing_tool" ? [tool] : helper ? [helper] : [],
  );

/** A share in whole percent; a small one is never "0%". */
const percent = (part: number, whole: number): string =>
  `${Math.min(100, Math.max(1, Math.round((part / Math.max(whole, 1)) * 100)))}%`;

/** "12 of the 48 found in the last 30 days"; of the newest ones when there are more. */
const shareOf = (
  prevented: number,
  { found, capped, windowDays }: Pick<HallucinationDetail, "found" | "capped" | "windowDays">,
): string =>
  `${prevented.toLocaleString("en-US")} of the ${capped ? "newest " : ""}${found.toLocaleString("en-US")} found in the last ${windowDays} days`;

/**
 * The most a fix can do: end its cause, and so every hallucination its traces
 * tie to it. A bound and not a measurement, so its words say "up to".
 */
export function possibleEffect(
  prevented: number,
  { found, capped, windowDays }: Pick<HallucinationDetail, "found" | "capped" | "windowDays">,
): FixEffect {
  const value = `Up to ${percent(prevented, found)} fewer hallucinations`;
  return {
    value,
    figure: value,
    unit: "",
    detail: `${shareOf(prevented, { found, capped, windowDays })}, if the change ends this cause`,
    tone: "good",
    basis: "runs",
    also: [],
  };
}

/** What every open fix of a hallucination could do together: no hallucination is in two. Null without one. */
export function possibleTotal(fixes: readonly Pick<Fix, "detail">[]): FixEffect | null {
  const details = fixes.flatMap(({ detail }) =>
    detail.source === "hallucination" ? [detail] : [],
  );
  const first = details[0];
  if (!first) return null;
  const prevented = details.reduce((sum, detail) => sum + detail.occurrences, 0);
  return {
    ...possibleEffect(prevented, first),
    figure: `Up to ${percent(prevented, first.found)}`,
    detail: shareOf(prevented, first),
  };
}

export function hallucinationFixes(
  projectId: string,
  { rows, found, capped, windowDays }: HallucinationFixInput,
  /** The catalog's names, by id. */
  names: ReadonlyMap<string, string>,
): HallucinationFix[] {
  const idOf = new Map([...names].map(([id, name]) => [name, id]));
  return rows.map((row) => {
    const words = fixWords(row, windowDays);
    const strength = strengthOf(row.sessions);
    return {
      // One fix per cause: its name is the same from one read to the next.
      sourceId: row.type,
      kind: KIND_OF_CAUSE[row.type],
      title: words.action,
      why: `${words.title}. ${words.proof}`,
      toolIds: [...new Set(toolsOf(row).map((name) => idOf.get(name) ?? name))],
      effect: possibleEffect(row.occurrences, { found, capped, windowDays }),
      evidence: { strength, label: EVIDENCE_LABEL[strength], detail: `Seen ${fixCount(row)}` },
      prompt: words.prompt,
      acted: row.acted,
      sessions: row.sessions,
      detail: {
        source: "hallucination",
        occurrences: row.occurrences,
        found,
        capped,
        windowDays,
        change: words.fix,
        steps: words.steps,
        places: row.places.map((place, at) => ({
          tool: place.tool,
          change: words.places[at]!,
          occurrences: place.occurrences,
          firstAt: place.firstAt,
        })),
        test: words.test,
        cases: row.cases.map((one) => ({
          turnId: one.turnId,
          kind: KIND_LABEL[one.kind],
          tool: one.tool,
          ask: one.ask,
          got: one.got,
          want: one.want,
          href: turnTracesHref(projectId, one.turnId, one.eventId),
        })),
      },
    };
  });
}
