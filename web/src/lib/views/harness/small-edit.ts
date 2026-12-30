import type { Proposal } from "./trainer";
import type { Playbook } from "./types";

/**
 * The size of a change (ADR-0039, decision 7). A candidate is a small edit of the live text, so a
 * person can read what changed, and the candidate keeps what the live text learned. Pure.
 *
 * Every candidate is measured against the live text, also one that starts from an earlier candidate:
 * a row of small edits cannot become a rewrite.
 */

/** The share of the live words that a new prompt keeps, in their order. */
export const MIN_KEPT = 0.8;
/** The words that a new prompt may add: this many, or this share of the live words when it is more. */
export const MAX_ADDED_WORDS = 150;
export const MAX_ADDED_SHARE = 0.3;
/** The lessons that one candidate adds, and all candidates of a run together. */
export const MAX_NEW_LESSONS = 3;
export const MAX_ADDED_LESSONS = 9;

export type LiveText = { text: string; playbook: Playbook | null };

/** Why a proposal is not a small edit of the live version. Null: it is one. */
export function tooLarge(proposal: Proposal, live: LiveText): string | null {
  return proposal.kind === "prompt"
    ? promptTooLarge(proposal.text, live.text)
    : playbookTooLarge(proposal.playbook, live.playbook);
}

function promptTooLarge(text: string, live: string): string | null {
  const [before, after] = [wordsOf(live), wordsOf(text)];
  const kept = inCommon(before, after);
  if (kept < before.length * MIN_KEPT) {
    return `It keeps ${kept} of the ${before.length} words of the live prompt, and must keep ${MIN_KEPT * 100}%.`;
  }
  const added = after.length - kept;
  const most = Math.max(MAX_ADDED_WORDS, Math.floor(before.length * MAX_ADDED_SHARE));
  return added > most ? `It adds ${added} words, and may add ${most}.` : null;
}

function playbookTooLarge({ items }: Playbook, live: Playbook | null): string | null {
  const texts = new Set(items.map(({ text }) => text));
  const old = live?.items ?? [];
  if (!old.every(({ text }) => texts.has(text))) return "It changes or removes a live lesson.";
  const added = items.length - old.length;
  return added > MAX_ADDED_LESSONS
    ? `It adds ${added} lessons, and may add ${MAX_ADDED_LESSONS}.`
    : null;
}

export function wordsOf(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

/** The words that two texts share, in the same order (the longest common subsequence). */
export function inCommon(a: readonly string[], b: readonly string[]): number {
  const most = Math.min(a.length, b.length);
  let start = 0;
  while (start < most && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < most - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  const [left, right] = [a.slice(start, a.length - end), b.slice(start, b.length - end)];
  let row = new Array<number>(right.length + 1).fill(0);
  for (const word of left) {
    const next = [0];
    for (let at = 0; at < right.length; at += 1) {
      next.push(
        word === right[at] ? (row[at] ?? 0) + 1 : Math.max(row[at + 1] ?? 0, next[at] ?? 0),
      );
    }
    row = next;
  }
  return start + end + (row.at(-1) ?? 0);
}
