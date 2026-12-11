"use client";

import { buttonVariants } from "@ratel/design-system/button-variants";
import { cn } from "@ratel/design-system/cn";
import { FilterBar, FilterChip } from "@ratel/design-system/filter-bar";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@ratel/design-system/menu";
import { Pending } from "@ratel/design-system/pending";
import { ListFilter } from "lucide-react";
import Link from "next/link";
import { type MouseEvent, useOptimistic, useTransition } from "react";
import { useStackedPush } from "@/lib/console/use-stacked-push";
import { formatCount } from "@/lib/readings/trace-signals/claims";
import type {
  FilterChipView,
  FilterOptionView,
  SentimentLinks,
} from "@/lib/views/traces/sentiment/page-links";

const LINK =
  "inline-flex items-center gap-1.5 rounded-sm px-1 text-ui text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-focus";

/**
 * The filters on Root cause analysis, right above the table they narrow: each
 * active one as a chip that removes itself, an "Add filter" menu (a status, a
 * reason, a cause or a tool, with how many tasks each holds), and a way to
 * clear them all. Every change is a URL, so back and share work. A removed chip
 * goes at once, and the panel's region dims while it reloads.
 */
export function RootCauseFilters({
  filters,
  options,
  clearHref,
}: {
  filters: readonly FilterChipView[];
  options: SentimentLinks["filterOptions"];
  clearHref: string;
}) {
  const [pending, startTransition] = useTransition();
  const push = useStackedPush(pending);
  const [chips, drop] = useOptimistic(filters, (current, field: FilterChipView["field"] | null) =>
    field === null ? [] : current.filter((filter) => filter.field !== field),
  );
  const go = (href: string, removes?: FilterChipView["field"] | null) =>
    startTransition(() => {
      if (removes !== undefined) drop(removes);
      push(href);
    });
  function clear(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0)
      return;
    event.preventDefault();
    go(clearHref, null);
  }
  const groups: Array<[string, readonly FilterOptionView[]]> = [
    ["Status", options.statuses],
    ["Reason", options.reasons],
    ["Cause", options.causes],
    ["Tool", options.tools],
  ];
  const shown = groups.filter(([, items]) => items.length > 0);
  return (
    <>
      <Pending when={pending} reach="region" />
      <FilterBar
        className="min-h-8"
        chips={chips.map((filter) => (
          <FilterChip
            key={filter.field}
            field={filter.label}
            value={filter.value}
            onRemove={() => go(filter.removeHref, filter.field)}
          />
        ))}
        addFilter={
          <>
            {shown.length > 0 ? (
              <Menu>
                <MenuTrigger
                  className={cn(buttonVariants({ variant: "ghost", size: "sm" }))}
                  data-root-cause-add-filter=""
                >
                  <ListFilter aria-hidden />
                  Add filter
                </MenuTrigger>
                <MenuContent className="max-h-96 w-64 overflow-y-auto">
                  {shown.map(([label, items], at) => (
                    <div key={label}>
                      {at > 0 ? <MenuSeparator /> : null}
                      <MenuGroup label={label}>
                        {items.map((item) => (
                          <MenuItem key={item.key} onClick={() => go(item.href)}>
                            <span className="flex w-full items-center justify-between gap-3">
                              <span className="truncate">{item.label}</span>
                              <span className="text-xs text-fg-subtle tabular-nums">
                                {formatCount(item.tasks)}
                              </span>
                            </span>
                          </MenuItem>
                        ))}
                      </MenuGroup>
                    </div>
                  ))}
                </MenuContent>
              </Menu>
            ) : null}
            {chips.length > 1 ? (
              <Link href={clearHref} scroll={false} className={LINK} onClick={clear}>
                Clear filters
              </Link>
            ) : null}
          </>
        }
      />
    </>
  );
}
