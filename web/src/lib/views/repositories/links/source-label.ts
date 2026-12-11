import type { TraceCommitSource } from "./schema";

/** How Ratel found a trace's commit, strongest first (`trace-commits.ts`). */
const SOURCE_LABEL: Record<TraceCommitSource, string> = {
  attribute: "from the trace's attribute",
  release_tag: "from the release tag",
  deployment: "from a GitHub deployment",
  inferred: "guessed from the time",
  manual: "set by hand",
};

/**
 * The words the trace's Commit section shows under the sha: the source, what named the commit
 * (the tag, or the attribute that held the sha), and the confidence when it is under 1.
 */
export function commitSourceLabel(commit: {
  source: string;
  confidence: number;
  ref: string | null;
}): string {
  const label = SOURCE_LABEL[commit.source as TraceCommitSource] ?? commit.source;
  const named = commit.ref ? ` ${commit.ref}` : "";
  const confidence =
    commit.confidence < 1 ? `, ${Math.round(commit.confidence * 100)}% confident` : "";
  return `${label}${named}${confidence}`;
}
