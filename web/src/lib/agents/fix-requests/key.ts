import { createHash } from "node:crypto";

/**
 * The content key of a fix (RTL-2302): what a person decides on. It names the fix, its latest
 * draft (the change) and its latest eval runs (the evidence). A new draft or a new eval run moves
 * the key, so a request opened on the old key is obsolete. Pure.
 */
export type FixKeyInput = {
  fixId: string;
  /** The ids of the fix's latest eval runs: its own eval set's and each task's. */
  evalIds: readonly string[];
  draftId: string | null;
  /**
   * A prompt edit's versions (RTL-2303): its base, its candidate and the live version. An edit of
   * the candidate or a new live version moves the key. Absent for every other fix.
   */
  versionKey?: string | null;
};

export function fixKey(input: FixKeyInput): string {
  const parts = [input.fixId, `draft:${input.draftId ?? "-"}`, ...[...input.evalIds].sort()];
  if (input.versionKey) parts.push(`version:${input.versionKey}`);
  return createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 32);
}
