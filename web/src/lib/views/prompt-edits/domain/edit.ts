/**
 * A minimal change to a prompt (RTL-2303): the model names each place to change by its exact
 * text and gives the new text, so a reviewer sees only what moved. Pure.
 */

export type PromptEdit = { find: string; replace: string };

export type EditResult = { ok: true; text: string } | { ok: false; reason: string };

export type DiffRow = { type: "same" | "add" | "del"; text: string };

/** The most of the prompt one proposal may remove: past it, the change is not minimal. */
const MAX_REMOVED_SHARE = 0.5;
/** The most text one proposal may add. */
const MAX_ADDED = 4_000;
const MAX_EDITS = 5;

/**
 * Apply edits to the base text. Each `find` occurs exactly once in the base and does not overlap
 * another edit; the result differs from the base and changes at most half of it.
 */
export function applyEdits(base: string, edits: readonly PromptEdit[]): EditResult {
  if (edits.length === 0) return { ok: false, reason: "The draft named no change." };
  if (edits.length > MAX_EDITS) return { ok: false, reason: `At most ${MAX_EDITS} changes.` };
  const spans: { start: number; end: number; replace: string }[] = [];
  for (const edit of edits) {
    if (!edit.find) return { ok: false, reason: "A change names no text to replace." };
    const start = base.indexOf(edit.find);
    if (start < 0) return { ok: false, reason: "A change names text that is not in the prompt." };
    if (base.indexOf(edit.find, start + 1) >= 0)
      return { ok: false, reason: "A change names text that occurs more than once." };
    spans.push({ start, end: start + edit.find.length, replace: edit.replace });
  }
  spans.sort((a, b) => a.start - b.start);
  for (let i = 1; i < spans.length; i++) {
    if (spans[i]!.start < spans[i - 1]!.end)
      return { ok: false, reason: "Two changes touch the same text." };
  }
  let text = "";
  let at = 0;
  let removed = 0;
  let added = 0;
  for (const span of spans) {
    text += base.slice(at, span.start) + span.replace;
    const kept = sharedEnds(base.slice(span.start, span.end), span.replace);
    removed += span.end - span.start - kept;
    added += span.replace.length - kept;
    at = span.end;
  }
  text += base.slice(at);
  if (text === base) return { ok: false, reason: "The draft changes nothing." };
  if (removed > Math.max(base.length, 1) * MAX_REMOVED_SHARE || added > MAX_ADDED)
    return {
      ok: false,
      reason: "The draft rewrites most of the prompt: it is not a minimal change.",
    };
  return { ok: true, text };
}

/** The lines of two texts, kept, removed or added (a longest-common-subsequence diff). */
export function diffLines(before: string, after: string): DiffRow[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const n = a.length;
  const m = b.length;
  // lcs[i][j]: the common lines of a[i..] and b[j..].
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] =
        a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      rows.push({ type: "same", text: a[i]! });
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) {
      rows.push({ type: "del", text: a[i]! });
      i++;
    } else {
      rows.push({ type: "add", text: b[j]! });
      j++;
    }
  }
  while (i < n) rows.push({ type: "del", text: a[i++]! });
  while (j < m) rows.push({ type: "add", text: b[j++]! });
  return rows;
}

/** The characters two texts share at their start and at their end. */
function sharedEnds(a: string, b: string): number {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  return start + end;
}
