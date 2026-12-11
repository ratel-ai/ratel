"use client";

import { FilterBar, FilterChip } from "@ratel/design-system/filter-bar";
import { Pending } from "@ratel/design-system/pending";
import Link from "next/link";
import { type MouseEvent, useOptimistic, useTransition } from "react";
import { useStackedPush } from "@/lib/console/use-stacked-push";
import type { FilterChipView } from "@/lib/views/traces/sentiment/page-links";

/**
 * The page's filters as chips; each one's removal is a URL, so back and share work. A removed
 * chip goes at once, and the page's body dims while it reloads.
 */

const LINK =
  "inline-flex items-center gap-1.5 rounded-sm px-1 text-ui text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus";

export function SentimentFilters({
  filters,
  clearHref,
}: {
  filters: readonly FilterChipView[];
  clearHref: string;
}) {
  return filters.length > 0 ? <Chips filters={filters} clearHref={clearHref} /> : null;
}

function Chips({ filters, clearHref }: { filters: readonly FilterChipView[]; clearHref: string }) {
  const [pending, startTransition] = useTransition();
  const push = useStackedPush(pending);
  const [chips, drop] = useOptimistic(filters, (current, field: FilterChipView["field"] | null) =>
    field === null ? [] : current.filter((filter) => filter.field !== field),
  );
  function go(href: string, field: FilterChipView["field"] | null) {
    startTransition(() => {
      drop(field);
      push(href);
    });
  }
  function clear(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
      return;
    event.preventDefault();
    go(clearHref, null);
  }
  return (
    <>
      <Pending when={pending} reach="body" />
      {chips.length > 0 ? (
        <FilterBar
          chips={chips.map((filter) => (
            <FilterChip
              key={filter.field}
              field={filter.label}
              value={filter.value}
              onRemove={() => go(filter.removeHref, filter.field)}
            />
          ))}
          addFilter={
            chips.length > 1 ? (
              <Link href={clearHref} scroll={false} className={LINK} onClick={clear}>
                Clear filters
              </Link>
            ) : null
          }
        />
      ) : null}
    </>
  );
}
