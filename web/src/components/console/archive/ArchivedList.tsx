"use client";

import { Button } from "@ratel/design-system/button";
import { Disclosure } from "@ratel/design-system/disclosure";
import { toast } from "@ratel/design-system/toast";
import { useRouter } from "next/navigation";
import { type ReactNode, useState, useTransition } from "react";
import { useUntilRead } from "@/components/console/archive/use-until-read";
import { formatTimestamp } from "@/lib/synthesis/traces/format";
import { relativeTimeLabel } from "@/lib/views/intents/adaptive-view";
import { settle } from "@/lib/views/quality/suggestions";

/** One archived issue or fix, as the list shows it. */
export interface ArchivedItem {
  id: string;
  title: ReactNode;
  /** What it is, in a few words. */
  label: string;
  /** ISO time it was archived; null when not known. */
  archivedAt: string | null;
}

type Outcome = { ok: true } | { ok: false; message: string };

/**
 * "Archived (N)" under a list (`sessionIssues`), closed by default: what a person archived, each
 * with "Unarchive". Unarchive runs at once; the row leaves, and comes back with the reason if the
 * server says no. Nothing shows when nothing is archived.
 */
export function ArchivedList<T extends ArchivedItem>({
  items,
  noun,
  putBack,
  now,
}: {
  items: readonly T[];
  /** "issue" or "fix": the words of the toasts. */
  noun: "issue" | "fix";
  putBack: (item: T) => Promise<Outcome>;
  now: string;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  // Unarchived here and not yet read again; a new read (the ids change) says it all.
  const [gone, setGone] = useUntilRead<ReadonlySet<string>>(
    items.map((item) => item.id).join("\n"),
    () => new Set(),
  );
  const shown = items.filter((item) => !gone.has(item.id));
  if (items.length === 0) return null;
  const at = new Date(now);
  const setOne = (id: string, on: boolean) =>
    setGone((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const restore = (item: T) => {
    setOne(item.id, true);
    startTransition(async () => {
      const outcome = await settle(() => putBack(item));
      if (!outcome.ok) {
        setOne(item.id, false);
        toast({
          title: `Couldn't unarchive the ${noun}`,
          description: outcome.message,
          tone: "danger",
        });
        return;
      }
      toast({ title: noun === "issue" ? "Issue unarchived" : "Fix unarchived" });
      router.refresh();
    });
  };
  return (
    <div data-archived-list={noun}>
      <Disclosure title={`Archived (${shown.length})`}>
        {shown.length === 0 ? (
          <p className="text-ui text-fg-muted">Nothing archived.</p>
        ) : (
          <ul className="flex flex-col divide-y divide-line rounded-lg border border-line">
            {shown.map((item) => (
              <li
                key={item.id}
                data-archived-item={item.id}
                className="flex min-w-0 flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-4"
              >
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="min-w-0 truncate text-ui text-fg">{item.title}</span>
                  <span className="text-xs text-fg-subtle">
                    {item.label}
                    {item.archivedAt ? (
                      <>
                        {" · Archived "}
                        <time dateTime={item.archivedAt} title={formatTimestamp(item.archivedAt)}>
                          {relativeTimeLabel(new Date(item.archivedAt), at)}
                        </time>
                      </>
                    ) : null}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  className="self-start sm:self-auto"
                  onClick={() => restore(item)}
                >
                  Unarchive
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Disclosure>
    </div>
  );
}
