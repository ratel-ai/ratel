import { Section } from "@ratel/design-system/section";
import type { TraceCommit as TraceCommitData } from "@/lib/views/repositories";
import { commitSourceLabel } from "@/lib/views/repositories/links/source-label";

/**
 * The commit that produced a trace, with a link to it on GitHub when its repository is linked.
 * Nothing when no commit is recorded (and the page passes none with `githubRepositories` off).
 */
export function TraceCommit({ commit }: { commit: TraceCommitData | null }) {
  if (!commit) return null;
  const short = commit.sha.slice(0, 7);
  const href = commit.repository
    ? `https://github.com/${commit.repository}/commit/${commit.sha}`
    : null;
  return (
    <Section title="Commit">
      <p className="flex flex-wrap items-center gap-2 text-ui">
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-fg hover:underline"
            title={commit.sha}
          >
            {short}
          </a>
        ) : (
          <span className="font-mono text-fg" title={commit.sha}>
            {short}
          </span>
        )}
        {commit.repository ? <span className="text-fg-muted">{commit.repository}</span> : null}
        <span className="text-xs text-fg-subtle">{commitSourceLabel(commit)}</span>
      </p>
    </Section>
  );
}
