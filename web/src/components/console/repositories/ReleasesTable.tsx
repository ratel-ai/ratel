import { cn } from "@ratel/design-system/cn";
import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { releaseRowView } from "@/lib/console/repositories/releases-view";
import type { Release } from "@/lib/views/repositories/releases/timeline";
import { releaseTracesHref } from "@/lib/views/repositories/releases/timeline";

const LINK =
  "inline-flex items-center gap-1 rounded-sm text-fg underline decoration-line-strong underline-offset-2 outline-none hover:decoration-fg-muted focus-visible:ring-2 focus-visible:ring-focus";

/**
 * The project's releases of the last 30 days, newest first (RAT-2206): when each first showed in
 * the traces, its traces, its error rate and the change from the release before, its cost per
 * trace, and its commit with the changes on GitHub. Each release opens its traces.
 */
export function ReleasesTable({
  projectId,
  releases,
}: {
  projectId: string;
  releases: readonly Release[];
}) {
  if (releases.length === 0) return null;
  const newestFirst = [...releases].reverse();
  return (
    <section aria-label="Releases" className="flex flex-col gap-2">
      <div>
        <h4 className="text-ui font-medium text-fg">Releases</h4>
        <p className="text-xs text-fg-subtle">
          From the version your traces send (service.version), last 30 days. Compare each release
          with the one before it.
        </p>
      </div>
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full text-ui">
          <thead className="text-left text-xs text-fg-subtle">
            <tr className="border-b border-line">
              <th className="px-3 py-2 font-normal">Release</th>
              <th className="px-3 py-2 font-normal">First seen</th>
              <th className="px-3 py-2 text-right font-normal">Traces</th>
              <th className="px-3 py-2 text-right font-normal">Errors</th>
              <th className="px-3 py-2 text-right font-normal">Cost</th>
              <th className="px-3 py-2 font-normal">Commit</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {newestFirst.map((release) => {
              const view = releaseRowView(release);
              return (
                <tr key={release.release} data-release={release.release}>
                  <td className="px-3 py-2">
                    <Link href={releaseTracesHref(projectId, release.release)} className={LINK}>
                      <span translate="no">{release.release}</span>
                    </Link>
                  </td>
                  <td className="px-3 py-2 text-fg-muted">
                    {release.firstSeenAt.slice(0, 16).replace("T", " ")} UTC
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {release.traces.toLocaleString()}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">
                    {view.errorRate}
                    {view.change ? (
                      <span
                        className={cn(
                          "ml-1.5 text-xs",
                          view.change.worse ? "text-danger" : "text-success",
                        )}
                      >
                        {view.change.text}
                      </span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums text-fg-muted">{view.cost}</td>
                  <td className="px-3 py-2">
                    {view.commit ? (
                      release.changesUrl ? (
                        <a
                          href={release.changesUrl}
                          target="_blank"
                          rel="noreferrer"
                          className={LINK}
                        >
                          <span translate="no">{view.commit}</span>
                          <ExternalLink aria-hidden className="size-3.5" />
                        </a>
                      ) : (
                        <span translate="no" className="text-fg-muted">
                          {view.commit}
                        </span>
                      )
                    ) : (
                      <span className="text-fg-subtle">Not found</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
