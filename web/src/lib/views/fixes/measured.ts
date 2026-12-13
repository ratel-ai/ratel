import type { Fix } from "@/lib/views/fixes/types";

/**
 * Fixes with `consoleRevamp` (Gian's proposal): two tables by what a reader
 * can trust. A fix its source measured on past runs sits above every fix
 * nobody tested yet, so the first rows are the ones to decide on. Each row
 * says its problem in Agent health's words, and its title shows the tool
 * names in full. Pure, client-safe.
 */

/** In table order. */
export const MEASURED_GROUPS = ["tested", "untested"] as const;

export type MeasuredGroup = (typeof MEASURED_GROUPS)[number];

export const MEASURED_GROUP_TITLES: Readonly<Record<MeasuredGroup, string>> = {
  tested: "Tested on your past runs",
  untested: "Not tested yet",
};

/** A part of a title: plain words, or one tool name to set in mono. */
export interface TitlePart {
  text: string;
  name: boolean;
}

/** The fixes split into the two tables, in the list's order, empty tables left out. */
export function measuredSections<T extends Pick<Fix, "effect">>(
  fixes: readonly T[],
): { group: MeasuredGroup; fixes: T[] }[] {
  return MEASURED_GROUPS.map((group) => ({
    group,
    fixes: fixes.filter((fix) => hasMeasuredEffect(fix) === (group === "tested")),
  })).filter((section) => section.fixes.length > 0);
}

/** True when the fix's source measured what it does on past runs, better or worse. */
export function hasMeasuredEffect(fix: Pick<Fix, "effect">): boolean {
  return fix.effect !== null;
}

/** The problem a row names: the worst issue it resolves and that issue's figure; null when it resolves none. */
export function fixProblem(
  fix: Pick<Fix, "issues">,
): { label: string; figure: string | null } | null {
  const worst = fix.issues[0];
  if (!worst) return null;
  return { label: worst.title, figure: worst.figure?.display ?? null };
}

/**
 * The title cut at each tool name it holds, so the names read in mono and in
 * full. A longer name wins over a shorter one it contains, and a name inside
 * a longer word (`notify_team` in `notify_team_v2`) is not a match.
 */
export function titleParts(title: string, names: readonly string[]): TitlePart[] {
  const sorted = [...new Set(names)].filter(Boolean).sort((a, b) => b.length - a.length);
  if (sorted.length === 0) return [{ text: title, name: false }];
  const pattern = new RegExp(`(?<![\\w])(${sorted.map(escapePattern).join("|")})(?![\\w])`, "g");
  const parts: TitlePart[] = [];
  let at = 0;
  for (const match of title.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > at) parts.push({ text: title.slice(at, start), name: false });
    parts.push({ text: match[0], name: true });
    at = start + match[0].length;
  }
  if (at < title.length) parts.push({ text: title.slice(at), name: false });
  return parts;
}

function escapePattern(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
