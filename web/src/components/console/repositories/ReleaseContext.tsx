"use client";

import { cn } from "@ratel/design-system/cn";
import { ExternalLink, Tag } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { releaseContextView } from "@/lib/console/repositories/releases-view";
import type { ReleaseContext as Context } from "@/lib/views/repositories/releases/timeline";

/** One read per issue time per page: reopening a panel does not ask again. */
const cache = new Map<string, Context | null>();

const FOCUS = "rounded-md outline-none focus-visible:ring-2 focus-visible:ring-focus";

function contextUrl(projectId: string, at: string): string {
  return `/api/projects/${encodeURIComponent(projectId)}/repositories/release-context?at=${encodeURIComponent(at)}`;
}

/**
 * An Agent health issue's release as one short row (RAT-2206): the release chip (opens its traces),
 * the error change from the release before, and its changes on GitHub; the rest is in the tooltip. Read when the issue opens; it shows nothing while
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
  const view = releaseContextView(context, at);
  return (
    <div
      className="flex flex-wrap items-center gap-2 text-xs text-fg-muted"
      data-release-context={view.release}
      title={view.title}
    >
      <Link
        href={context.tracesHref}
        className={cn(
          FOCUS,
          "inline-flex items-center gap-1 border border-line px-1.5 py-0.5 text-fg hover:bg-hover",
        )}
        aria-label={`Traces of release ${view.release}`}
      >
        <Tag aria-hidden className="size-3" />
        <span translate="no">{view.release}</span>
      </Link>
      {view.errors ? (
        <span className="tabular-nums">
          Errors {view.errors.from} →{" "}
          <span className={view.errors.worse ? "text-danger" : "text-success"}>
            {view.errors.to}
          </span>
        </span>
      ) : null}
      {context.changesUrl ? (
        <a
          href={context.changesUrl}
          target="_blank"
          rel="noreferrer"
          className={cn(FOCUS, "inline-flex items-center gap-1 hover:text-fg")}
        >
          Changes
          <ExternalLink aria-hidden className="size-3" />
        </a>
      ) : null}
    </div>
  );
}
