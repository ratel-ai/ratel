import type { PiiFinding } from "@/lib/ingest/pii/types";

/**
 * One finding per character. Two detectors, or two rules, can claim overlapping ranges (a card
 * number is also a run of digits after "account number"). The winner is chosen in this order:
 *
 * 1. a rule or a field name before a model: their answer is the same on every delivery;
 * 2. the longer range: masking the whole value leaves no piece of it behind;
 * 3. the higher confidence;
 * 4. the earlier start.
 *
 * A finding that loses only a part of its range keeps the rest (`clipped`): what a detector found
 * is never left readable because another finding took some of it. With `text`, a part that holds
 * no letter and no digit is dropped, and a kept part starts and ends on one.
 *
 * The result is sorted by start and has no overlap.
 */
export function mergeFindings(findings: readonly PiiFinding[], text?: string): PiiFinding[] {
  if (findings.length < 2) return findings.filter((finding) => finding.end > finding.start);
  const ranked = [...findings].sort(
    (a, b) =>
      Number(a.source === "model") - Number(b.source === "model") ||
      b.end - b.start - (a.end - a.start) ||
      b.confidence - a.confidence ||
      a.start - b.start,
  );
  // Sorted by start, with no overlap: so sorted by end too, and searched in halves.
  const kept: PiiFinding[] = [];
  for (const finding of ranked) {
    if (finding.end <= finding.start) continue;
    let at = firstEndingAfter(kept, finding.start);
    let from = finding.start;
    const parts: PiiFinding[] = [];
    const part = (start: number, end: number) => {
      const whole = start === finding.start && end === finding.end;
      if (whole) parts.push(finding);
      else {
        const [partStart, partEnd] = text === undefined ? [start, end] : trimmed(text, start, end);
        if (partEnd > partStart) {
          parts.push({ ...finding, start: partStart, end: partEnd, clipped: true });
        }
      }
    };
    const first = at;
    for (; at < kept.length && kept[at].start < finding.end; at++) {
      if (kept[at].start > from) part(from, kept[at].start);
      from = Math.max(from, kept[at].end);
    }
    if (from < finding.end) part(from, finding.end);
    // Each part goes before the kept finding that follows it.
    let shift = 0;
    for (const each of parts) {
      let index = first + shift;
      while (index < kept.length && kept[index].start < each.start) index++;
      kept.splice(index, 0, each);
      shift = index - first + 1;
    }
  }
  return kept;
}

/** The index of the first finding that ends after `offset`; `kept.length` when none does. */
function firstEndingAfter(kept: readonly PiiFinding[], offset: number): number {
  let low = 0;
  let high = kept.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (kept[middle].end > offset) high = middle;
    else low = middle + 1;
  }
  return low;
}

const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

/** The range without the spaces and the marks at its ends; empty when it holds nothing else. */
function trimmed(text: string, start: number, end: number): [number, number] {
  while (start < end && !LETTER_OR_DIGIT.test(text[start])) start++;
  while (end > start && !LETTER_OR_DIGIT.test(text[end - 1])) end--;
  return [start, end];
}
