"use client";

import { ExternalLink, GitCommitHorizontal } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { releaseContextText } from "@/lib/console/repositories/releases-view";
import type { ReleaseContext as Context } from "@/lib/views/repositories/releases/timeline";

/** One read per issue time per page: reopening a panel does not ask again. */
const cache = new Map<string, Context | null>();

const LINK =
  "inline-flex items-center gap-1 rounded-sm text-fg underline decoration-line-strong underline-offset-2 outline-none hover:decoration-fg-muted focus-visible:ring-2 focus-visible:ring-focus";

function contextUrl(projectId: string, at: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/repositories/release-context?at=${encodeURIComponent(at)}`;
}

/**
 * "Started 1 day after release 3.11.0 …" on an Agent health issue (RAT-2206), with links to that
 * release's traces and its changes on GitHub. Read when the issue opens; it shows nothing while
 * it loads, when the project links no repository, or when no release came before the issue.
 */
export function ReleaseContext({ projectId, at }: { projectId: string; at: string }) {
  const key = `${projectId}:${at}`;
  const [context, setContext] = useState<Context | null>(() => cache.get(key) ?? null);

  useEffect(() => {
    if (cache.has(key)) {
      setContext(cache.get(key) ?? null);
      return;
    }
    const controller = new AbortController();
    fetch(contextUrl(projectId, at), { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        const body = (await response.json()) as { ok: boolean; context?: Context | null };
        const value = response.ok && body.ok ? (body.context ?? null) : null;
        cache.set(key, value);
        setContext(value);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [key, projectId, at]);

  if (!context) return null;
  return (
    <p
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-line px-3 py-2 text-ui text-fg-muted"
      data-release-context={context.release}
    >
      <GitCommitHorizontal aria-hidden className="size-4 shrink-0" />
      <span className="text-fg">{releaseContextText(context, at)}</span>
      <Link href={context.tracesHref} className={LINK}>
        Traces of {context.release}
      </Link>
      {context.changesUrl ? (
        <a href={context.changesUrl} target="_blank" rel="noreferrer" className={LINK}>
          Changes since {context.previous}
          <ExternalLink aria-hidden className="size-3.5" />
        </a>
      ) : null}
    </p>
  );
}
