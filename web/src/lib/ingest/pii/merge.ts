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
 * The result is sorted by start and has no overlap.
 */
export function mergeFindings(findings: readonly PiiFinding[]): PiiFinding[] {
  if (findings.length < 2) return [...findings];
  const ranked = [...findings].sort(
    (a, b) =>
      Number(a.source === "model") - Number(b.source === "model") ||
      b.end - b.start - (a.end - a.start) ||
      b.confidence - a.confidence ||
      a.start - b.start,
  );
  const kept: PiiFinding[] = [];
  for (const finding of ranked) {
    if (finding.end <= finding.start) continue;
    if (kept.some((other) => finding.start < other.end && other.start < finding.end)) continue;
    kept.push(finding);
  }
  return kept.sort((a, b) => a.start - b.start);
}
