"use client";

import { Button } from "@ratel/design-system/button";
import { cn } from "@ratel/design-system/cn";
import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { releaseRowView, releasesPage } from "@/lib/console/repositories/releases-view";
import { releaseVersionOf } from "@/lib/views/repositories/links/release-tags";
import type { Release } from "@/lib/views/repositories/releases/timeline";
import { releaseTracesHref } from "@/lib/views/repositories/releases/timeline";

/** How many releases show at first, and how many each Load more adds. */
export const RELEASES_PAGE = 5;

const LINK =
  "inline-flex items-center gap-1 rounded-sm text-fg underline decoration-line-strong underline-offset-2 outline-none hover:decoration-fg-muted focus-visible:ring-2 focus-visible:ring-focus";

/**
 * The project's releases of the last 30 days, newest first, 5 at a time with Load more (RAT-2206, RAT-2219): when each first showed in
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
  const [shown, setShown] = useState(RELEASES_PAGE);
  if (releases.length === 0) return null;
  const { rows: visible, more } = releasesPage(releases, shown);
  return (
    <section aria-label="Releases" className="flex flex-col gap-2">
      <div>
        <h4 className="text-ui font-medium text-fg">Releases</h4>
        <p className="text-xs text-fg-subtle">Last 30 days, from service.version.</p>
      </div>
      <div className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full text-ui">
          <thead className="text-left text-xs text-fg-subtle">
            <tr className="border-b border-line">
              <th className="px-3 py-2 font-normal">Release</th>
              <th className="px-3 py-2 font-normal">First seen</th>
              <th className="px-3 py-2 text-right font-normal">Traces</th>
              <th className="px-3 py-2 text-right font-normal">Errors</th>
              <th className="px-3 py-2 text-right font-normal">Cost / trace</th>
              <th className="px-3 py-2 font-normal">Commit</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {visible.map((release) => {
              const view = releaseRowView(release);
              return (
                <tr key={release.release} data-release={release.release}>
                  <td className="px-3 py-2">
                    <Link href={releaseTracesHref(projectId, release.release)} className={LINK}>
                      <span translate="no" title={release.release}>
                        {releaseVersionOf(release.release) ?? release.release}
                      </span>
                    </Link>
                  </td>
                  <td className="px-3 py-2 text-fg-muted">{release.firstSeenAt.slice(0, 10)}</td>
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
                      <span className="text-fg-subtle">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {more > 0 ? (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          onClick={() => setShown((count) => count + RELEASES_PAGE)}
        >
          Load more ({more})
        </Button>
      ) : null}
    </section>
  );
}
